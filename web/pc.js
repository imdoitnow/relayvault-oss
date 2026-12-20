"use strict";
const $ = (selector) => document.querySelector(selector);
const dialog = $("dialog");
let view,
  expires = 0,
  busy = false;
function node(tag, text, cls = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = cls;
  return el;
}
function lock(msg = "") {
  view = null;
  expires = 0;
  dialog.close();
  $("#editor").reset();
  $("#auth").reset();
  $("#list").replaceChildren();
  $("#stats").replaceChildren();
  $("#notice").textContent = $("#policy").textContent = $("#search").value = "";
  $("#dashboard").hidden = $("#logout").hidden = $("#expiry").hidden = true;
  $("#auth").hidden = false;
  $("#auth p[role=alert]").textContent = msg;
}
function draw() {
  const { device, accounts } = view;
  const active = device?.until > Date.now();
  const allowed = accounts.filter((a) => a.allowed && active);
  const stats = $("#stats");
  stats.replaceChildren();
  for (const [label, value] of [
    ["등록 계정", accounts.length],
    ["허용 계정", allowed.length],
    ["기기 상태", active ? "승인됨" : device ? "만료" : "미승인"],
  ]) {
    const card = node("article", label);
    card.append(node("b", value));
    stats.append(card);
  }
  $("#device").textContent = device ? "기기 폐기" : "이 PC 승인";
  $("#device").className = device ? "danger" : "primary";
  $("#policy").textContent = active
    ? "승인 만료 · " + new Date(device.until).toLocaleString("ko-KR")
    : device
      ? "만료된 기기를 폐기한 뒤 다시 승인하세요."
      : "이 PC를 승인한 뒤 계정별 로그인을 허용할 수 있습니다.";
  const list = $("#list");
  list.replaceChildren();
  const query = $("#search").value.trim().toLowerCase();
  for (const a of accounts) {
    if (
      !(a.name + " " + a.login + " " + (a.serviceUrl || ""))
        .toLowerCase()
        .includes(query)
    )
      continue;
    const row = node("div", ""),
      info = node("section", "");
    info.append(
      node("span", a.name),
      node("p", a.login + (a.serviceUrl ? " → " + a.serviceUrl : "")),
    );
    const grant = node(
      "button",
      active && a.allowed ? "권한 회수" : "로그인 허용",
      active && a.allowed ? "saved" : "",
    );
    grant.disabled = !active;
    grant.onclick = () => {
      if (
        !a.allowed &&
        !confirm(a.name + " 계정을 이 PC의 에이전트에 허용할까요?")
      )
        return;
      const names = accounts
        .filter((x) => (x === a ? !x.allowed : x.allowed))
        .map((x) => x.name);
      submit(
        { action: "grant", id: device.id, names },
        "권한이 변경되었습니다.",
      );
    };
    const del = node("button", "삭제", "danger");
    del.onclick = () => {
      if (confirm(a.name + " 계정을 삭제할까요?"))
        submit({ action: "remove", name: a.name }, "삭제되었습니다.");
    };
    row.append(info, grant, del);
    list.append(row);
  }
  if (!list.children.length)
    list.append(
      node(
        "p",
        accounts.length
          ? "검색 결과가 없습니다."
          : "등록된 계정이 없습니다. 테스트 계정을 등록하세요.",
      ),
    );
}
async function submit(body, note = "") {
  if (busy) return;
  busy = true;
  $("#auth").inert = $("#logout").disabled = true;
  $("#dashboard").inert = true;
  try {
    const response = await fetch("/api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      lock(
        "요청을 완료할 수 없습니다. 관리 비밀번호와 입력값을 확인하고 다시 로그인하세요.",
      );
      return;
    }
    if (body.action === "logout") {
      lock();
      return;
    }
    const result = await response.json();
    if (result.locked) {
      lock();
      return;
    }
    view = result.view;
    expires = result.expires;
    $("#auth").hidden = true;
    $("#dashboard").hidden = $("#logout").hidden = $("#expiry").hidden = false;
    $("#notice").textContent = note;
    draw();
    tick();
  } catch {
    lock("로컬 서비스 연결을 확인하세요.");
  } finally {
    busy = false;
    $("#auth").inert = $("#logout").disabled = false;
    $("#dashboard").inert = false;
  }
}
function tick() {
  if (!view) return;
  const left = Math.ceil((expires - Date.now()) / 1000);
  if (left <= 0) return lock("관리 세션이 만료되었습니다.");
  $("#expiry").textContent =
    "남은 시간 " +
    Math.floor(left / 60) +
    ":" +
    String(left % 60).padStart(2, "0");
  if (
    view.device &&
    view.device.until <= Date.now() &&
    $("#stats article:last-child b")?.textContent === "승인됨"
  ) {
    view.accounts.forEach((a) => (a.allowed = false));
    draw();
  }
}
$("#auth").onsubmit = (e) => {
  e.preventDefault();
  const password = new FormData(e.target).get("password");
  e.target.reset();
  submit({ action: "login", password });
};
$("#logout").onclick = () => submit({ action: "logout" });
$("#reload").onclick = () => submit({ action: "review" });
$("#device").onclick = () => {
  const revoke = !!view.device;
  if (
    confirm(
      revoke
        ? "이 PC의 모든 로그인 권한을 폐기할까요?"
        : "24시간 동안 이 PC를 승인할까요? 처음에는 계정이 공개되지 않습니다.",
    )
  )
    submit({ action: revoke ? "revoke" : "approve" });
};
$("#search").oninput = draw;
$("#add").onclick = () => dialog.showModal();
$("#cancel").onclick = () => dialog.close();
dialog.onclose = () => $("#editor").reset();
$("#editor").onsubmit = (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  dialog.close();
  e.target.reset();
  submit(
    { action: "add", ...data },
    "등록되었습니다. 로그인 권한은 별도로 허용하세요.",
  );
};
setInterval(tick, 1000);
submit({ action: "review" });
