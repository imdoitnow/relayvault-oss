import { vaultOrigin, inspect, submit, post } from "./form.js";
const tabId = Number(location.hash.slice(1));
const status = document.querySelector("#status"),
  button = document.querySelector("#submit"),
  code = document.querySelector("#code");
const hex = (bytes) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
async function start() {
  if (!vaultOrigin) {
    status.textContent = "서버 주소가 없습니다. build-extension.mjs로 확장을 생성하세요.";
    return;
  }
  const tab = await chrome.tabs.get(tabId);
  const login = tab.url;
  if (!login || !login.startsWith("https://")) throw Error();
  const target = await inspect(tabId, login);
  const add = document.querySelector("#register");
  add.disabled = false;
  add.onclick = async () => {
    add.disabled = true;
    try {
      const check = await inspect(tabId, login);
      if (check.documentIds[0] !== target.documentIds[0]) throw Error();
      const url = vaultOrigin + "/";
      const draft = await chrome.tabs.create({
        url: "about:blank",
        windowId: tab.windowId,
      });
      await new Promise((r) => setTimeout(r, 250));
      await chrome.tabs.update(draft.id, { url });
      for (let i = 0; i < 100; i++) {
        const tab = await chrome.tabs.get(draft.id);
        if (tab.status === "complete" && tab.url === url) {
          const [r] = await chrome.scripting.executeScript({
            target: { tabId: draft.id },
            func: (url, login) =>
              location.href === url &&
              !window.dispatchEvent(
                new CustomEvent("relayvault-draft", {
                  cancelable: true,
                  detail: login,
                }),
              ),
            args: [url, login],
          });
          if (!r?.result) throw Error();
          window.close();
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw Error();
    } catch {
      status.textContent =
        "등록 화면을 열지 못했습니다. 주소와 확장 버전을 확인하세요.";
      add.disabled = false;
    }
  };
  const proof = hex(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(proof + "\n" + login),
  );
  document.querySelector("#site").textContent = login;
  code.hidden = false;
  code.textContent = hex(new Uint8Array(digest))
    .slice(0, 16)
    .toUpperCase()
    .match(/.{4}/g)
    .join(" ");
  status.textContent =
    "신뢰하는 기기의 관리 화면에서 해당 계정의 ‘로그인 승인’을 선택하고 이 코드를 입력하세요. 승인 후 60초 안에 아래 버튼을 누르세요.";
  button.disabled = false;
  const timer = setTimeout(() => window.close(), 180000);
  button.onclick = async () => {
    button.disabled = true;
    try {
      const current = await inspect(tabId, login);
      if (current.documentIds[0] !== target.documentIds[0]) throw Error();
      const data = await post({ proof, login });
      await submit(target, login, data);
      status.textContent =
        "로그인 양식을 제출했습니다. 원래 탭에서 결과를 확인하세요.";
    } catch (error) {
      if (error.status === 403) {
        status.textContent = "관리 화면에서 일회 승인을 확인하세요.";
        button.disabled = false;
        return;
      }
      status.textContent =
        "로그인 요청을 완료하지 못했습니다. 원래 탭을 확인하세요.";
    } finally {
      if (button.disabled) {
        code.remove();
        button.onclick = null;
        clearTimeout(timer);
        setTimeout(() => window.close(), 5000);
      }
    }
  };
}
start().catch(() => {
  status.textContent =
    "이 탭에서 지원하는 양식을 찾지 못했습니다. 주소 매개변수가 없는 HTTPS 페이지에서 아이디와 비밀번호 또는 현재 비밀번호만 한 번에 제출하는 표준 POST 양식을 사용하세요.";
});
