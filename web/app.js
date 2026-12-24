const $ = (selector) => document.querySelector(selector);
const editor = $("#editor"),
  dialog = $("dialog"),
  auth = $("#auth");
const labels = { saved: "자동화 허용", paused: "에이전트 공개" };
const areas = {
  qa: "에이전트 연결 가능",
  work: "업무 보관 전용",
  personal: "개인 보관 전용",
};
let scope,
  generation = 0;
let token,
  watchSession,
  timer,
  countdown,
  expiresAt,
  accounts = [],
  selected,
  action;

let draft;
window.addEventListener("relayvault-draft", (event) => {
  if (
    token ||
    draft ||
    location.pathname !== "/" ||
    location.search ||
    location.hash ||
    connectionRequest ||
    typeof event.detail !== "string" ||
    event.detail.length > 2048
  )
    return;
  const url = URL.parse(event.detail);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.origin === location.origin ||
    url.origin + url.pathname !== event.detail
  )
    return;
  draft = { login: url.href, until: Date.now() + 180000 };
  event.preventDefault();
});
const storageKey = "relayvault.session";
function remember(value) {
  try {
    if (value) sessionStorage.setItem(storageKey, value);
    else sessionStorage.removeItem(storageKey);
  } catch {}
}
function lock(message = "") {
  remember(null);
  $("#expiry").hidden = true;
  clearRunner();
  $("#pair").close();
  $("#pair-form").reset();
  draft = undefined;
  clearTimeout(timer);
  clearInterval(countdown);
  clearInterval(watchSession);
  $("#fill-dialog").close();
  $("#fill-form").reset();
  $("#fill-destination").textContent = "";
  closeDevices();
  $("#remote").close();
  $("#remote-list").replaceChildren();
  $("#consent").reset();
  $("#remote-account").replaceChildren();
  $("#extra-accounts").replaceChildren();
  $("#request-details").textContent = "";
  $("#remote-scope").textContent = "";
  generation++;
  scope = undefined;
  $("#change").hidden = true;
  $("#archives").hidden = true;
  archiveDialog.close();
  archiveForm.reset();
  resetPreview();
  $("#security").close();
  clearActivity();
  $("#rotation").reset();
  folders = [];
  folder = null;
  scopes = [];
  collapsed.clear();
  manager.close();
  $("#organize-error").textContent = "";
  for (const id of [
    "tree",
    "account-folder",
    "parent",
    "destination",
    "location",
    "organize-heading",
    "organize-note",
  ])
    $("#" + id).replaceChildren();
  organize.reset();
  $("#policy").textContent = "";
  token = selected = null;
  $("#dashboard h1").textContent = "계정 관리";
  accounts = [];
  dialog.close();
  editor.reset();
  $("#list").replaceChildren();
  $("#stats").replaceChildren();
  $("#search").value = $("#notice").textContent = "";
  $("#dashboard").hidden = $("#logout").hidden = true;
  auth.hidden = false;
  auth.reset();
  $("#auth p[role=alert]").textContent = message;
  auth.elements.password.focus();
}

async function api(action, data = {}, archive = false) {
  const current = token;
  const response = await fetch(archive ? "./archive" : "./api", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + current,
    },
    body: JSON.stringify({ scope, ...data, action }),
  });
  const result = await response.json();
  if (current !== token) throw Error("세션이 변경되었습니다.");
  if (response.status === 401 && current) lock("세션이 만료되었습니다.");
  if (archive && !response.ok)
    throw Error(
      {
        400: "파일과 백업 암호, 선택한 영역을 확인하세요.",
        403: "현재 관리 비밀번호를 확인하세요.",
        404: "백업할 계정이 없습니다.",
        409: "미리보기가 만료되었거나 대상이 변경되었습니다. 다시 확인하세요.",
        413: "웹에서는 1MiB 이하의 백업만 지원합니다.",
        422: "관리 비밀번호와 다른 16자 이상의 백업 암호를 사용하세요.",
        429: "시도가 많습니다. 1분 후 다시 시도하세요.",
      }[response.status] || "백업 작업에 실패했습니다.",
    );
  if (action === "changePassword" && response.status === 503) {
    if (result.rotation === "revoked") {
      lock(
        "연결 권한을 폐기하고 관리 세션을 종료했습니다. 비밀번호는 바뀌지 않았습니다. 기존 비밀번호로 로그인해 다시 시도하세요.",
      );
      throw Error("비밀번호 저장 실패");
    }
    throw Error(
      "비밀번호와 권한을 변경하지 못했습니다. 저장소 상태를 확인하세요.",
    );
  }
  if (action === "folder" && response.status === 503)
    throw Error(
      "폴더 변경을 완료하지 못했습니다. 저장소 상태와 폴더 목록을 다시 확인하세요.",
    );
  if (
    ["issueService", "revokeRunner"].includes(action) &&
    response.status === 409
  )
    throw Object.assign(
      Error("권한 대상이 변경되었습니다. 계정 관리로 돌아가 다시 확인하세요."),
      { stale: true },
    );
  if (!response.ok)
    throw Error(
      {
        401: "비밀번호를 확인하세요.",
        403: "현재 비밀번호를 확인하세요.",
        409: "중복된 별칭이거나 변경된 계정입니다. 새로고침하세요.",
        422:
          action === "changePassword"
            ? "기존과 다른 16자 이상의 새 비밀번호를 입력하세요."
            : "로그인 URL 또는 아이디 변경 시 비밀번호를 다시 입력하세요.",
        503: "QA 서비스에 연결할 수 없습니다. 서비스 상태를 확인하세요.",
        429: "로그인 시도가 많습니다. 1분 후 다시 시도하세요.",
      }[response.status] ||
        "로그인 URL과 서비스 주소를 확인하세요. 서비스 주소는 경로와 포트가 없는 HTTPS 주소여야 합니다.",
    );
  return result;
}

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

let folders = [],
  folder = null,
  scopes = [],
  collapsed = new Set();
const parentOf = (p) => p.split("/").slice(0, -1).join("/");
function matches(path, p) {
  return (
    p === null || (p === "" ? !path : path === p || path?.startsWith(p + "/"))
  );
}
function choose(p) {
  folder = p;
  $("#search").value = "";
  render();
}
function options(select, value, exclude) {
  select.replaceChildren(
    new Option(select.id === "parent" ? "최상위" : "미분류", ""),
    ...folders
      .filter((p) => !exclude || !matches(p, exclude))
      .map((p) => new Option(p, "" + p)),
  );
  select.value = value || "";
}
function tree() {
  const root = $("#tree");
  root.replaceChildren();
  function item(path, label, depth) {
    const line = element("div", "");
    line.className = "branch";
    line.style.paddingInlineStart = depth * 12 + "px";
    const children = path && folders.filter((p) => parentOf(p) === path);
    if (children?.length) {
      const toggle = element("button", collapsed.has(path) ? "▸" : "▾");
      toggle.setAttribute("aria-label", label + " 하위 폴더");
      toggle.setAttribute("aria-expanded", String(!collapsed.has(path)));
      toggle.onclick = () => {
        if (!collapsed.delete(path)) collapsed.add(path);
        tree();
      };
      line.append(toggle);
    }
    const button = element("button", label);
    button.setAttribute("aria-pressed", String(folder === path));
    button.append(
      element("small", accounts.filter((a) => matches(a.folder, path)).length),
    );
    button.onclick = () => choose(path);
    line.append(button);
    root.append(line);
    if (children?.length && !collapsed.has(path))
      for (const p of children) item(p, p.split("/").at(-1), depth + 1);
  }
  item(null, "전체 계정", 0);
  item("", "미분류", 0);
  for (const p of folders.filter((p) => !p.includes("/"))) item(p, p, 0);
  $("#folder-actions").hidden = !folder;
  $("#location").textContent = folder ?? "전체 계정";
  if (folder === "") $("#location").textContent = "미분류";
}
const manager = $("#organize"),
  organize = $("#organize-form");
function organizeFolder(op, a) {
  const move = op === "move",
    remove = op === "remove",
    create = op === "create";
  const from = create ? null : folder;
  organize.reset();
  $("#organize-heading").textContent = move
    ? a.name + " 이동"
    : create
      ? "폴더 만들기"
      : remove
        ? "빈 폴더 삭제"
        : "폴더 수정";
  $("#organize-note").textContent = remove
    ? from +
      " 폴더와 이 폴더에 지정된 접근 권한을 삭제합니다. 비어 있는 폴더만 삭제할 수 있습니다."
    : "이동하면 상위 폴더의 서비스 계정 접근 권한이 추가되거나 해제될 수 있습니다.";
  const name = $("#folder-name");
  name.parentElement.hidden = name.disabled = remove || move;
  name.value = create || move ? "" : from.split("/").at(-1);
  const dest = move ? $("#destination") : $("#parent");
  for (const el of [$("#destination"), $("#parent")])
    el.parentElement.hidden = el.disabled = remove || el !== dest;
  options(
    dest,
    move ? a.folder : create ? folder : parentOf(from),
    move ? null : from,
  );
  $("#organize-submit").textContent = remove ? "삭제" : move ? "이동" : "저장";
  const error = $("#organize-error");
  error.textContent = "";
  organize.onsubmit = async (e) => {
    e.preventDefault();
    const to = remove
      ? null
      : move
        ? dest.value
        : [dest.value, name.value.trim().normalize("NFC")]
            .filter(Boolean)
            .join("/");
    if (!move && !remove && (!name.value.trim() || name.value.includes("/"))) {
      error.textContent = "폴더 이름에 /를 사용할 수 없습니다.";
      return;
    }
    $("#organize-submit").disabled = true;
    try {
      if (move)
        await api("move", {
          scope: a.area,
          name: a.name,
          revision: a.revision,
          folder: to,
        });
      else await api("folder", { from, to });
      manager.close();
      collapsed.clear();
      folder = remove ? parentOf(from) || null : to;
      $("#search").value = "";
      await refresh();
    } catch (e) {
      error.textContent = move
        ? e.message
        : "중복된 이름, 비어 있지 않은 폴더 또는 잘못된 경로입니다. 최대 8단계까지 가능합니다.";
    } finally {
      $("#organize-submit").disabled = false;
    }
  };
  manager.showModal();
}
$("#new-folder").onclick = () => organizeFolder("create");
$("#rename-folder").onclick = () => organizeFolder("rename");
$("#remove-folder").onclick = () => organizeFolder("remove");
$("#organize-cancel").onclick = () => manager.close();

function render() {
  tree();
  const stats = $("#stats"),
    list = $("#list");
  stats.replaceChildren();
  for (const status of ["all", "saved", "paused"]) {
    const card = element("article", labels[status] || "전체 계정");
    card.append(
      element(
        "b",
        accounts.filter(
          (a) =>
            status === "all" ||
            (status === "saved" ? a.runners?.length : a.mcpApproved),
        ).length,
      ),
    );
    stats.append(card);
  }
  list.replaceChildren();
  for (const a of accounts) {
    if (!matches(a.folder, folder)) continue;
    const host = new URL(a.login).host;
    if (
      !(a.name + " " + host + " " + (a.folder || ""))
        .toLowerCase()
        .includes($("#search").value.trim().toLowerCase())
    )
      continue;
    const row = document.createElement("div");
    const title = element("span", a.name);
    title.append(
      element("p", host),
      element(
        "p",
        [a.folder || "미분류", areas[a.area]].filter(Boolean).join(" · "),
      ),
    );
    if (a.mcpUntil)
      title.append(
        element(
          "p",
          (a.mcpApproved ? "접근 만료 예정 · " : "접근 만료 · ") +
            formatTime(a.mcpUntil),
        ),
      );
    if (a.lastSuccess || a.lastFailure)
      title.append(
        element(
          "p",
          "로그인 성공 " +
            formatTime(a.lastSuccess) +
            " · 실패 " +
            formatTime(a.lastFailure),
        ),
      );
    const badge = element(
      "em",
      a.fillPending
        ? "승인 대기"
        : a.runners?.length
          ? "연결됨"
          : a.mcpApproved
            ? "공개"
            : a.legacyMail
              ? "메일 보관"
              : a.autofill
                ? "비공개"
                : "이전 계정",
    );
    badge.className = a.runners?.length ? "saved" : "new";
    row.append(title, badge);
    const actions = document.createElement("div");
    actions.className = "account-actions";
    if (a.autofill && a.mcpApproved) {
      const b = element("button", a.fillPending ? "승인 취소" : "로그인 승인");
      b.onclick = async () => {
        if (!a.fillPending) return approveFill(a);
        try {
          await api("cancelFill", {
            scope: a.area,
            name: a.name,
            revision: a.revision,
          });
          await refresh();
        } catch (e) {
          $("#notice").textContent = e.message;
        }
      };
      actions.append(b);
    }
    if (a.autofill) {
      const similar = element("button", "같은 사이트 추가");
      similar.onclick = () => startDraft(a.login, a);
      actions.append(similar);
    }
    const move = element("button", "이동");
    move.onclick = () => organizeFolder("move", a);
    actions.append(move);
    const history = element("button", "접속 이력");
    history.onclick = () => showActivity(a);
    actions.append(history);
    for (const op of ["update", "delete"]) {
      if (op === "update" && a.legacyMail) continue;
      const button = element(
        "button",
        op === "update" ? (a.autofill ? "수정" : "전환") : "삭제",
      );
      if (op === "delete") button.className = "danger";
      button.onclick = () => edit(op, a);
      actions.append(button);
    }
    row.append(actions);
    list.append(row);
  }
  if (!list.children.length)
    list.append(
      element(
        "p",
        accounts.length
          ? "검색 결과가 없습니다."
          : "등록된 계정이 없습니다. 첫 계정을 등록하세요.",
      ),
    );
}

async function refresh() {
  const request = ++generation;
  try {
    const result = await api("library");
    if (request !== generation) return;
    accounts = result.accounts;
    folders = result.folders;
    if (folder && !folders.includes(folder)) folder = null;
    render();
    return true;
  } catch {
    if (request !== generation) return;
    $("#notice").textContent =
      "목록을 불러오지 못했습니다. 연결과 볼트 키를 확인하세요.";
  }
}
auth.onsubmit = async (event) => {
  event.preventDefault();
  $("#auth button").disabled = true;
  try {
    const session = await api("login", {
      password: auth.elements.password.value,
    });
    token = session.token;
    remember(token);
    await unlock(session);
  } catch (error) {
    $("#auth p[role=alert]").textContent = error.message;
  } finally {
    auth.reset();
    $("#auth button").disabled = false;
  }
};
$("#logout").onclick = async () => {
  try {
    await api("logout");
    lock();
  } catch {
    lock("서버 세션 종료를 확인하지 못했습니다.");
  }
};
$("#search").oninput = render;
$("#reload").onclick = refresh;
$("#add").onclick = () => edit("create");
$("#cancel").onclick = () => dialog.close();
dialog.oncancel = (event) => {
  if ($("#save").disabled) event.preventDefault();
};
function approveFill(a) {
  const dialog = $("#fill-dialog"),
    form = $("#fill-form"),
    error = $("#fill-form [role=alert]");
  form.reset();
  error.textContent = "";
  $("#fill-destination").textContent = a.name + " · " + a.login;
  $("#fill-close").onclick = () => dialog.close();
  form.onsubmit = async (event) => {
    event.preventDefault();
    const code = $("#fill-code").value.replaceAll(" ", "").toLowerCase();
    if (!/^[a-f0-9]{16}$/.test(code)) {
      error.textContent = "확장 창의 코드 16자를 확인하세요.";
      return;
    }
    try {
      await api("allowFill", {
        scope: a.area,
        name: a.name,
        revision: a.revision,
        code,
      });
      dialog.close();
      form.reset();
      $("#notice").textContent =
        "60초 안에 확장 창에서 로그인을 완료하세요. 이후 새로고침해 이력을 확인할 수 있습니다.";
      await refresh();
    } catch (e) {
      error.textContent = e.message;
    }
  };
  dialog.showModal();
}
function approvalVisibility() {
  const visible = scope === "qa" && action !== "delete";
  $("#approval").hidden = !visible;
  if (!visible) $("#approve").checked = false;
  $("#access").hidden = !$("#approve").checked;
  $("#access-until").disabled = $("#access").hidden;
}
$("#approve").onchange = approvalVisibility;
const suggestion = $("#service-suggestion");
function clearSuggestion() {
  suggestion.hidden = true;
  suggestion.querySelector("p").textContent = "";
  suggestion.querySelector("button").onclick = null;
}
function siteAddress(value) {
  const u = URL.parse(value);
  if (
    !u ||
    u.protocol !== "https:" ||
    u.port ||
    u.username ||
    u.password ||
    u.origin === location.origin ||
    !u.hostname.includes(".") ||
    /(?:\.|\.local|\.localhost|\.\d+)$/.test(u.hostname)
  )
    return null;
  return u;
}
// Suggest locally. Do not fetch a pasted URL or send its query to the vault.
function suggestService() {
  clearSuggestion();
  const { login, serviceUrl } = editor.elements;
  const u = siteAddress(login.value);
  if (!u || serviceUrl.value || action === "delete") return;
  let candidate, reason;
  if (u.search || u.hash) {
    const q = u.searchParams;
    if (
      u.hash ||
      new Set(q.keys()).size !== q.size ||
      q.get("response_type") !== "code" ||
      !q.get("client_id") ||
      !q.get("redirect_uri")
    )
      return;
    const redirect = siteAddress(q.get("redirect_uri"));
    if (!redirect || redirect.hash) return;
    login.value = u.origin + u.pathname;
    candidate = redirect.origin + "/";
    reason =
      "인증 주소에서 찾았습니다. 일회성 정보는 지웠습니다. 로그인 시작 경로와 실제 이용할 사이트를 모두 확인하세요.";
  } else {
    const sites = new Set(
      accounts
        .filter((a) => a.area === scope && a.login === u.href && a.serviceUrl)
        .map((a) => a.serviceUrl),
    );
    if (sites.size !== 1) return;
    candidate = sites.values().next().value;
    reason =
      "같은 로그인 URL에 등록된 서비스입니다. 이 계정으로 이용할 사이트인지 확인하세요.";
  }
  suggestion.querySelector("p").textContent = reason + " " + candidate;
  suggestion.querySelector("button").onclick = () => {
    serviceUrl.value = candidate;
    clearSuggestion();
    serviceUrl.focus();
  };
  suggestion.hidden = false;
}
editor.onreset = clearSuggestion;
editor.elements.login.oninput = suggestService;
editor.elements.serviceUrl.oninput = clearSuggestion;
editor.elements.namedItem("name").oninput = () => {
  $("#approve").checked = false;
  approvalVisibility();
};
function startDraft(login, source) {
  const url = new URL(login);
  const same = accounts.filter(
    (a) => a.autofill && new URL(a.login).origin === url.origin,
  );
  const paths = new Set(same.map((a) => a.folder || ""));
  const area =
    source?.area ??
    (same.length && same.every((a) => a.area === same[0].area)
      ? same[0].area
      : scopes[0]);
  edit("create");
  scope = area;
  $("#storage").value = area || "";
  $("#account-folder").value = source
    ? source.folder || ""
    : paths.size === 1
      ? [...paths][0]
      : "";
  editor.elements.login.value = login;
  suggestService();
  const base = url.hostname.replace(/[^a-z0-9-]+/gi, "-").slice(0, 52);
  let name = base;
  for (let i = 2; accounts.some((a) => a.name === name); i++)
    name = base + "-" + i;
  editor.elements.namedItem("name").value = name;
  approvalVisibility();
  $("#hint").textContent =
    "등록할 주소와 폴더를 확인하세요. 아이디, 비밀번호, 공개 권한은 복사하지 않습니다.";
  editor.elements.user.focus();
}
function edit(op, a) {
  selected = a;
  scope = a?.area ?? scopes[0];
  action = op;
  editor.reset();
  const deleting = op === "delete";
  options($("#account-folder"), a ? a.folder : folder);
  $("#storage-label").hidden = !scope || !!a;
  $("#storage").value = scope || "";
  $("#storage").onchange = () => {
    scope = $("#storage").value;
    approvalVisibility();
    suggestService();
  };
  $("#fields").hidden = deleting;
  for (const input of editor.querySelectorAll("#fields input")) {
    input.disabled = deleting;
    input.value = a?.[input.name] ?? "";
  }
  suggestService();
  editor.elements.namedItem("name").readOnly = !!a;
  const until = a?.mcpUntil;
  $("#access-until").value = until
    ? new Date(until - new Date(until).getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 19)
    : "";
  $("#approve").checked = !!a?.mcpApproved;

  approvalVisibility();
  editor.elements.pass.required = !a;
  $("h2").textContent = deleting ? "계정 삭제" : a ? "계정 수정" : "계정 등록";
  if (a && scope)
    $("h2").textContent = areas[scope] + " · " + $("h2").textContent;
  $("#hint").textContent = deleting
    ? a.name + " 계정과 저장된 세션을 볼트에서 삭제합니다. 복구할 수 없습니다."
    : a
      ? a.autofill
        ? "로그인 URL 또는 아이디를 변경하면 비밀번호를 다시 입력하세요. 서비스 주소만 바꾸면 권한이 유지됩니다. 그 외 수정은 개별 자동화 토큰과 원격 기기 승인을 해제합니다."
        : "저장하면 기존 조회 설정과 저장된 사이트 세션을 지우고 로그인 전용으로 전환합니다. URL이나 아이디를 변경하면 비밀번호를 다시 입력하세요."
      : "별칭에는 영문, 숫자, 밑줄과 하이픈을 사용할 수 있습니다.";
  $("#save").textContent = deleting ? "삭제 확인" : "저장";
  $("#editor p[role=alert]").textContent = "";
  dialog.showModal();
}
editor.onsubmit = async (event) => {
  event.preventDefault();
  $("#cancel").disabled = $("#save").disabled = true;
  try {
    const until = $("#access-until");
    if (
      action !== "delete" &&
      [editor.elements.login, editor.elements.serviceUrl].some((field) =>
        /[?#]/.test(field.value),
      )
    )
      throw Error(
        "주소의 쿼리와 해시를 지우고 로그인 시작 주소와 서비스 주소를 확인하세요.",
      );
    if (
      $("#approve").checked &&
      until.value &&
      !(new Date(until.value).getTime() > Date.now())
    )
      throw Error("미래의 만료 시각을 지정하거나 기한을 비워 두세요.");
    await api(action, {
      name: selected?.name,
      autofill: true,
      convert: !!selected && !selected.autofill,
      revision: selected?.revision,
      mcpApproved: $("#approve").checked,
      mcpUntil:
        $("#approve").checked && $("#access-until").value
          ? new Date($("#access-until").value).getTime()
          : null,
      mcpAccess: $("#approve").checked ? "fill" : undefined,
      ...Object.fromEntries(new FormData(editor)),
    });
    if (action !== "delete" && folder !== null)
      folder = $("#account-folder").value;
    dialog.close();
    $("#notice").textContent =
      action === "delete" ? "계정을 삭제했습니다." : "계정을 저장했습니다.";
    $("#search").value = "";
    await refresh();
  } catch (error) {
    $("#editor p[role=alert]").textContent = error.message;
  } finally {
    $("#cancel").disabled = $("#save").disabled = false;
  }
};

const security = $("#security"),
  rotation = $("#rotation");
$("#change").onclick = () => {
  $("#rotation [role=alert]").textContent = "";
  security.showModal();
};
$("#dismiss").onclick = () => security.close();
security.onclose = () => rotation.reset();
security.oncancel = (event) => {
  if ($("#rotate").disabled) event.preventDefault();
};
rotation.onsubmit = async (event) => {
  event.preventDefault();
  const fields = rotation.elements;
  const error = $("#rotation [role=alert]");
  if (fields.next.value !== fields.confirm.value) {
    error.textContent = "새 비밀번호가 일치하지 않습니다.";
    return;
  }
  $("#dismiss").disabled = $("#rotate").disabled = true;
  try {
    await api("changePassword", {
      password: fields.current.value,
      newPassword: fields.next.value,
    });
    lock("비밀번호를 변경했습니다. 새 비밀번호로 로그인하세요.");
  } catch (e) {
    error.textContent = e.message;
  } finally {
    $("#dismiss").disabled = $("#rotate").disabled = false;
  }
};

const activity = $("#activity"),
  logList = $("#activity-list"),
  reset = $("#reset-session"),
  warning = $("#reset-warning"),
  exitActivity = $("#activity-close");
const activityNames = {
  testStarted: "원격 테스트 시작",
  testPassed: "원격 테스트 통과",
  testFailed: "원격 테스트 실패",
  runnerIssued: "자동화 토큰 발급",
  runnerUsed: "실행 환경에 로그인 정보 전달",
  runnerRevoked: "자동화 권한 폐기",
  browserLinked: "반복 로그인 연결",
  browserRevoked: "브라우저 해제",
  loginRequested: "에이전트 로그인 요청",
  loginSubmitted: "양식 제출",
  submissionFailed: "양식 제출 실패",
  fillApproved: "확장 로그인 승인",
  fillReleased: "확장에 로그인 정보 전달",
  fillCancelled: "확장 승인 취소",
  sessionExpired: "재사용 기한 만료로 세션 삭제",
  created: "계정 등록",
  restored: "백업에서 복구",
  updated: "계정 수정",
  approved: "T3 접근 허용",
  expirySet: "T3 접근 기한 설정",
  expiryCleared: "T3 접근 기한 해제",
  sessionOnly: "T3 저장된 세션만 허용",
  sessionRequired: "T3 조회 중단 · 세션 확인 필요",
  revoked: "에이전트 공개 해제",
  reset: "세션 초기화",
  resumed: "로그인 중단 해제",
  loginStarted: "로그인 시도 시작",
  loginSuccess: "로그인 성공",
  loginFailure: "로그인 실패",
  reused: "저장된 세션으로 조회",
  readFailure: "조회 실패",
};
const sourceNames = { web: "관리 화면", mcp: "MCP", cli: "CLI" };
const stageNames = {
  mail: "메일 조회",
  deviceApproval: "기기 승인 확인",
  unauthorized: "인증 필요(401)",
  forbidden: "접근 거부(403)",
  missing: "페이지 없음(404)",
  rateLimit: "요청 제한(429)",
  server: "서버 오류(5xx)",
  passwordForm: "두 번째 비밀번호 입력 화면",
  connection: "연결",
  form: "입력칸 확인",
  submit: "양식 제출·화면 이동",
  target: "조회 화면",
  marker: "인증 확인",
  content: "본문 확인",
};
const localTime = new Intl.DateTimeFormat("ko-KR", {
  dateStyle: "short",
  timeStyle: "medium",
  hour12: false,
});
const formatTime = (value) =>
  value == null ? "기록 없음" : localTime.format(value);
let activeRow;
function clearActivity() {
  activeRow = null;
  activity.close();
  logList.replaceChildren();
  logList.hidden = false;
  $("#activity-name").textContent =
    $("#activity-summary").textContent =
    $("#activity-message").textContent =
      "";
  reset.hidden = warning.hidden = true;
  exitActivity.disabled = reset.disabled = false;
  exitActivity.textContent = "닫기";
  reset.textContent = "세션 초기화";
}
async function showActivity(a) {
  activeRow = a;
  $("#activity-name").textContent = a.name + " · " + new URL(a.login).host;
  const message = $("#activity-message");
  message.textContent = "이력을 불러오는 중…";
  activity.showModal();
  try {
    const { events, success, failure } = await api("history", {
      scope: a.area,
      name: a.name,
      revision: a.revision,
    });
    if (activeRow !== a) return;
    $("#activity-summary").textContent =
      "양식 제출은 사이트의 로그인 성공을 보장하지 않습니다.";
    message.textContent = events.length
      ? "최근 50건까지 · 기기 현지 시각"
      : "기록된 이력이 없습니다.";
    for (const { at, kind, source, stage, serviceId } of events) {
      const item = element("li", "");
      item.append(
        element(
          "strong",
          activityNames[kind] + (stage ? " · " + stageNames[stage] : ""),
        ),
        element(
          "span",
          sourceNames[source] +
            (serviceId ? " · " + serviceId.slice(0, 12) : "") +
            " · " +
            formatTime(at),
        ),
      );
      logList.append(item);
    }
    reset.hidden = !a.hasSession;
  } catch (error) {
    if (activeRow === a) message.textContent = error.message;
  }
}
function dismissActivity() {
  if (reset.disabled) return;
  if (warning.hidden) return clearActivity();
  warning.hidden = true;
  logList.hidden = false;
  exitActivity.textContent = "닫기";
  reset.textContent = "세션 초기화";
}
activity.oncancel = (event) => {
  event.preventDefault();
  dismissActivity();
};
exitActivity.onclick = dismissActivity;
reset.onclick = async () => {
  if (warning.hidden) {
    warning.hidden = false;
    logList.hidden = true;
    exitActivity.textContent = "취소";
    reset.textContent = "초기화 확인";
    exitActivity.focus();
    return;
  }
  const a = activeRow;
  exitActivity.disabled = reset.disabled = true;
  try {
    await api("resetSession", {
      scope: a.area,
      name: a.name,
      revision: a.revision,
    });
    if (activeRow !== a) return;
    clearActivity();
    $("#notice").textContent = a.name + " 계정의 저장된 세션을 초기화했습니다.";
    await refresh();
  } catch (error) {
    if (activeRow !== a) return;
    reset.hidden = warning.hidden = true;
    exitActivity.disabled = reset.disabled = false;
    exitActivity.textContent = "닫기";
    $("#activity-message").textContent = error.message;
    await refresh();
  }
};

const archiveDialog = $("#archive-dialog"),
  archiveForm = $("#archive-form"),
  mode = $("#archive-mode"),
  fileInput = $("#archive-file"),
  runArchive = $("#archive-run"),
  archiveClose = $("#archive-close"),
  preview = $("#archive-preview"),
  archiveError = $("#archive-form [role=alert]");
let ticket;
function resetPreview() {
  ticket = undefined;
  preview.textContent = archiveError.textContent = "";
  const exporting = mode.value === "export";
  $("#archive-upload").hidden = exporting;
  fileInput.required = !exporting;
  $("#archive-repeat").hidden = !exporting;
  $("#archive-confirm").required = exporting;
  $("#archive-note").textContent = exporting
    ? "관리 비밀번호와 다른 암호를 사용하세요. 암호를 잃으면 복구할 수 없습니다."
    : "같은 영역의 파일만 복구합니다. 기존 별칭은 건너뜁니다.";
  runArchive.textContent = exporting ? "백업 다운로드" : "복구 미리보기";
  runArchive.disabled = false;
}
$("#archives").onclick = () => {
  archiveForm.reset();
  resetPreview();
  scope = $("#archive-area").value;
  $("#archive-area").onchange = () => {
    scope = $("#archive-area").value;
    resetPreview();
  };
  $("#archive-title").textContent = "백업 및 복구";
  archiveDialog.showModal();
};
archiveForm.oninput = () => {
  if (!archiveClose.disabled) resetPreview();
};
mode.onchange = resetPreview;
archiveClose.onclick = () => archiveDialog.close();
archiveDialog.oncancel = (e) => {
  if (archiveClose.disabled) e.preventDefault();
};
archiveDialog.onclose = () => {
  archiveForm.reset();
  resetPreview();
};
archiveForm.onsubmit = async (e) => {
  e.preventDefault();
  const session = token,
    area = scope;
  const action = ticket ? "restore" : mode.value;
  const data = {
    password: $("#archive-admin").value,
    phrase: $("#archive-phrase").value,
    ticket,
  };
  archiveError.textContent = "";
  const busy = (value) => {
    for (const input of archiveForm.elements) input.disabled = value;
  };
  busy(true);
  try {
    if (action === "export") {
      if (data.phrase !== $("#archive-confirm").value)
        throw Error("백업 암호 확인이 일치하지 않습니다.");
    } else {
      const file = fileInput.files[0];
      if (!file || file.size > 1048576)
        throw Error("1MiB 이하의 백업 파일을 선택하세요.");
      data.file = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(",")[1]);
        reader.onerror = () => reject(Error("파일을 읽을 수 없습니다."));
        reader.readAsDataURL(file);
      });
    }
    if (session !== token || area !== scope) return;
    const result = await api(action, data, true);
    if (action === "preview") {
      preview.textContent =
        formatTime(Date.parse(result.created)) +
        " · 추가 " +
        result.aliases.length +
        "개 · 중복 " +
        result.skipped +
        "개" +
        (result.aliases.length ? "\n" + result.aliases.join(", ") : "");
      ticket = result.aliases.length ? result.ticket : undefined;
      if (ticket) runArchive.textContent = "복구 확정";
      return;
    }
    if (action === "export") {
      const bytes = Uint8Array.from(atob(result.file), (c) => c.charCodeAt(0));
      const link = document.createElement("a");
      link.href = URL.createObjectURL(
        new Blob([bytes], { type: "application/octet-stream" }),
      );
      link.download = "relayvault-" + area + "-" + Date.now() + ".rvb";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      $("#notice").textContent =
        result.count + "개 계정의 암호화 백업을 생성했습니다.";
    } else {
      $("#notice").textContent =
        result.count + "개 계정을 복구했습니다. T3 권한은 별도로 설정하세요.";
      $("#search").value = "";
    }
    archiveDialog.close();
    if (action === "restore") await refresh();
  } catch (error) {
    if (token === session) {
      resetPreview();
      archiveError.textContent = error.message;
    }
  } finally {
    busy(false);
  }
};

const devices = $("#device-dialog"),
  deviceList = $("#device-list"),
  deviceResult = $("#device-result"),
  deviceAll = $("#device-all");
let deviceGeneration = 0;
function closeDevices() {
  deviceGeneration++;
  devices.close();
  deviceList.replaceChildren();
  deviceResult.textContent = "";
  deviceAll.hidden = true;
}
function updateExpiry() {
  const seconds = Math.ceil((expiresAt - Date.now()) / 1000);
  if (seconds <= 0) return lock("세션이 만료되었습니다.");
  const two = (n) => String(n).padStart(2, "0");
  const display = $("#expiry");
  display.dateTime = "PT" + seconds + "S";
  display.textContent =
    "만료까지 " + two(Math.floor(seconds / 60)) + ":" + two(seconds % 60);
}
async function checkSession() {
  if (!token || document.hidden) return;
  updateExpiry();
  if (!token) return;
  try {
    await api("ping");
    if (
      accounts.some(
        (a) =>
          (a.mcpApproved && a.mcpUntil <= Date.now()) ||
          a.runners?.some((g) => g.until <= Date.now()) ||
          a.fillPending,
      )
    )
      await refresh();
  } catch {
    /* api clears the screen on revoked sessions */
  }
}
document.addEventListener("visibilitychange", checkSession);
async function loadDevices(action = "sessions", id) {
  const generation = ++deviceGeneration;
  deviceList.replaceChildren();
  deviceAll.hidden = true;
  deviceResult.textContent = "확인 중…";
  try {
    let message = "";
    if (action !== "sessions") {
      const { count } = await api(action, { id });
      message = count + "개 세션을 종료했습니다.";
    }
    const rows = await api("sessions");
    if (generation !== deviceGeneration) return;
    for (const row of rows) {
      const item = element("section", "");
      item.append(
        element("strong", row.device + (row.current ? " · 현재 세션" : "")),
        element(
          "p",
          "로그인 " +
            formatTime(row.started) +
            "\n만료 " +
            formatTime(row.expires),
        ),
      );
      if (!row.current) {
        const button = element("button", "이 세션 로그아웃");
        button.onclick = () => loadDevices("revokeSession", row.id);
        item.append(button);
      }
      deviceList.append(item);
    }
    deviceResult.textContent = message;
    deviceAll.hidden = rows.length < 2;
  } catch (error) {
    if (generation === deviceGeneration)
      deviceResult.textContent = error.message;
  }
}
$("#devices").onclick = () => {
  devices.showModal();
  loadDevices();
};
$("#device-close").onclick = closeDevices;
devices.oncancel = (e) => {
  e.preventDefault();
  closeDevices();
  $("#remote").close();
  $("#remote-list").replaceChildren();
  $("#consent").reset();
  $("#remote-account").replaceChildren();
  $("#extra-accounts").replaceChildren();
  $("#request-details").textContent = "";
  $("#remote-scope").textContent = "";
};
deviceAll.onclick = () => loadDevices("revokeOthers");

let pairId = /^#pair=([a-f0-9]{64})$/.exec(location.hash)?.[1];
if (pairId) history.replaceState(null, "", location.pathname);
const pairDialog = $("#pair"),
  pairForm = $("#pair-form");
const pairCode = pairForm.elements.code;
function normalizeCode(value) {
  return value
    .replace(/[\s\u200B]/gu, "")
    .replace(/[a-f]/g, (c) => c.toUpperCase());
}
pairCode.oninput = () => {
  const cursor = normalizeCode(
    pairCode.value.slice(0, pairCode.selectionStart),
  ).length;
  pairCode.value = normalizeCode(pairCode.value);
  pairCode.setSelectionRange(cursor, cursor);
};
pairDialog.onclose = () => {
  pairId = null;
  pairForm.reset();
};
$("#pair-deny").onclick = async () => {
  try {
    await api("pairDeny", { id: pairId });
  } catch {
    $("#notice").textContent = "연결 요청이 만료됐거나 이미 처리되었습니다.";
  } finally {
    pairDialog.close();
  }
};
pairForm.onsubmit = async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(pairForm));
  pairForm.elements.password.value = "";
  $("#pair-approve").disabled = true;
  try {
    await api("pairApprove", {
      ...data,
      code: normalizeCode(data.code),
      hours: Number(data.hours),
      id: pairId,
      scope: "qa",
    });
    pairDialog.close();
    $("#notice").textContent =
      "승인했습니다. 설치 창에서 연결 완료를 확인한 뒤 서비스 계정에 권한을 지정하세요.";
  } catch (err) {
    $("#pair-error").textContent =
      "기기 이름 중복, 확인 코드, 비밀번호와 5분 제한을 확인하세요.";
  } finally {
    $("#pair-approve").disabled = false;
  }
};
let connectionRequest = /^#connect=([a-f0-9]{64})$/.exec(location.hash)?.[1];
if (connectionRequest) history.replaceState(null, "", location.pathname);
const remote = $("#remote"),
  remoteMessage = $("#remote-message");
$("#remote-close").onclick = () => remote.close();
remote.onclose = () => {
  connectionRequest = null;
  $("#consent").reset();
};
$("#connections").onclick = () => remoteDialog();
async function remoteDialog(id) {
  const setup = $("#setup"),
    consent = $("#consent"),
    select = $("#remote-account");
  remoteMessage.textContent = "";
  setup.hidden = !!id;
  consent.hidden = !id;
  if (!remote.open) remote.showModal();
  try {
    if (!id) {
      const { devices, url } = await api("remoteList");
      const output = $("#instructions"),
        name = $("#project-name"),
        kind = $("#client-kind");
      function renderCommand() {
        const alias = name.value.trim();
        output.textContent = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(alias)
          ? {
              codex:
                "codex mcp add " +
                alias +
                " --url " +
                url +
                "\ncodex mcp login " +
                alias,
              project: "[mcp_servers." + alias + ']\nurl = "' + url + '"',
              url,
            }[kind.value]
          : "";
        $("#copy-connection").disabled = !output.textContent;
        $("#client-help").textContent = !output.textContent
          ? "영문·숫자·하이픈·밑줄로 이름을 입력하세요."
          : kind.value === "project"
            ? "신뢰하는 프로젝트의 .codex/config.toml에 추가하고 프로젝트에서 codex mcp login " +
              alias +
              " 명령을 실행하세요."
            : "연결할 기기에서 OAuth 로그인을 시작하고 이 관리 화면에서 기기를 승인하세요. 이름은 로컬 서버를 구분하는 용도입니다.";
      }
      name.oninput = kind.onchange = renderCommand;
      renderCommand();
      $("#copy-connection").onclick = async () => {
        try {
          await navigator.clipboard.writeText(output.textContent);
          remoteMessage.textContent = "복사했습니다.";
        } catch {
          remoteMessage.textContent = "위 내용을 직접 선택해 복사하세요.";
        }
      };
      const list = $("#remote-list");
      list.replaceChildren();
      if (!devices.length) list.textContent = "연결된 기기가 없습니다.";
      for (const d of devices) {
        const section = element("section", ""),
          button = element("button", "연결 해제");
        section.append(
          element("strong", d.label),
          element(
            "p",
            d.accounts.join(", ") +
              " · 주소 확인" +
              " · 만료 " +
              formatTime(d.until),
          ),
          button,
        );
        button.onclick = async () => {
          button.disabled = true;
          try {
            await api("remoteRevoke", { id: d.id });
            await remoteDialog();
          } catch {
            remoteMessage.textContent = "연결 상태를 다시 확인하세요.";
          } finally {
            button.disabled = false;
          }
        };
        list.append(section);
      }
      return;
    }
    $("#allow").disabled = $("#deny").disabled = true;
    const request = await api("remoteRequest", { id });
    $("#request-details").textContent =
      request.client + " · " + request.callback;
    select.replaceChildren(
      new Option("계정을 선택하세요", ""),
      ...request.accounts.map((a) => new Option(a.account, a.account)),
    );
    const extra = $("#extra-accounts");
    select.onchange = () => {
      extra.replaceChildren();
      if (select.value)
        for (const row of request.accounts.filter(
          (r) => r.account !== select.value,
        )) {
          const label = element("label", ""),
            box = document.createElement("input");
          box.type = "checkbox";
          box.value = row.account;
          label.className = "permission";
          label.append(
            box,
            element(
              "span",
              "추가 허용 · " + row.account + " · " + row.loginUrl,
            ),
          );
          extra.append(label);
        }
      const a = request.accounts.find((a) => a.account === select.value);
      $("#allow").disabled = !a;
      $("#remote-scope").textContent = a
        ? a.loginUrl
        : request.accounts.length
          ? ""
          : "먼저 계정에서 에이전트 공개를 허용하세요.";
    };
    select.onchange();
    $("#deny").disabled = false;
    async function decide(approve) {
      $("#allow").disabled = $("#deny").disabled = true;
      try {
        const { redirect } = await api(
          approve ? "remoteApprove" : "remoteDeny",
          {
            id,
            account: select.value,
            extra: [...extra.querySelectorAll("input:checked")].map((box) => {
              const { account, loginUrl } = request.accounts.find(
                (r) => r.account === box.value,
              );
              return { account, loginUrl };
            }),
            label: $("#remote-label").value,
            loginUrl: request.accounts.find((a) => a.account === select.value)
              ?.loginUrl,
          },
        );
        if (remote.open && connectionRequest === id) location.replace(redirect);
      } catch {
        remoteMessage.textContent =
          "요청이 만료되었거나 권한이 변경됐습니다. 연결을 다시 시작하세요.";
      }
    }
    consent.onsubmit = (e) => {
      e.preventDefault();
      decide(true);
    };
    $("#deny").onclick = () => decide(false);
  } catch {
    remoteMessage.textContent =
      "연결 정보를 확인할 수 없습니다. 요청이 만료됐는지 확인하세요.";
  }
}

const runner = $("#token-page"),
  runnerForm = $("#runner-form"),
  runnerError = $("#runner-error");
let previewNames,
  serviceEvents = [],
  services = [],
  editingService,
  canService = false;
const runnerType = $("#runner-type");
const policyMode = $("#policy-mode"),
  policyFolders = $("#policy-folders"),
  grace = $("#policy-grace"),
  savePolicy = $("#policy-save");
const deadline = (t) => (t === 8640000000000000 ? "만료 없음" : formatTime(t));
const accessPreview = $("#policy-preview"),
  auditFilter = $("#audit-filter");
function updatePreview() {
  accessPreview.replaceChildren();
  accessPreview.hidden = runnerType.value !== "service";
  if (accessPreview.hidden) return;
  const folders = Array.from(policyFolders.selectedOptions, (o) => o.value);
  const manual = new Set(
    Array.from(
      $("#runner-accounts").querySelectorAll("input:checked"),
      (el) => JSON.parse(el.value).name,
    ),
  );
  const added = [],
    removed = [],
    kept = [];
  for (const a of accounts) {
    if (a.area !== "qa" || !a.mcpApproved) continue;
    const before =
      editingService && a.runners?.some((r) => r.id === editingService.id);
    const after =
      policyMode.value === "all" ||
      (policyMode.value === "folders"
        ? folders.some((path) => matches(a.folder, path))
        : manual.has(a.name));
    if (after) (before ? kept : added).push(a.name);
    else if (before) removed.push(a.name);
  }
  accessPreview.append(
    element(
      "b",
      "적용 후 " + (added.length + kept.length) + "개 · 현재 목록 기준",
    ),
  );
  for (const [key, label, items] of [
    ["added", "추가", added],
    ["removed", "제외", removed],
    ["kept", "유지", kept],
  ]) {
    const line = element(
      "div",
      label +
        " " +
        items.length +
        "개" +
        (items.length ? " · " + items.join(", ") : ""),
    );
    line.className = key;
    accessPreview.append(line);
  }
  if (policyMode.value !== "manual")
    accessPreview.append(
      element("small", "앞으로 조건을 충족하는 계정에도 자동 적용됩니다."),
    );
  previewNames = [...added, ...kept].sort();
}
function renderEvents() {
  const rows = serviceEvents.filter(
    (e) => !auditFilter.value || e.id === auditFilter.value,
  );
  const labels = {
    paired: "기기 연결",
    issued: "토큰 발급",
    rotated: "토큰 교체",
    policy: "권한 변경",
    delivered: "로그인 정보 전달",
    revoked: "권한 폐기",
    folder: "폴더 정책 변경",
  };
  $("#audit-summary").textContent =
    "기록 " +
    rows.length +
    "건 · 정보 전달 " +
    rows.filter((e) => e.kind === "delivered").length +
    "건";
  $("#audit-events").replaceChildren(
    ...rows.map((e) => {
      const li = element(
        "li",
        labels[e.kind] + (e.account ? " · " + e.account : ""),
      );
      li.append(
        element(
          "small",
          formatTime(e.at) + " · " + e.label + " · " + e.id.slice(0, 12),
        ),
      );
      return li;
    }),
  );
}
auditFilter.onchange = renderEvents;
runnerForm.addEventListener("change", (event) => {
  if (
    event.target.closest("#runner-accounts") ||
    event.target === policyFolders ||
    event.target.id === "runner-folder"
  )
    updatePreview();
});
policyMode.onchange = runnerType.onchange = () => {
  const svc = runnerType.value === "service",
    inherited = svc && policyMode.value !== "manual";
  $("#service-warning").hidden = $("#policy-panel").hidden = !svc;
  $("#dynamic-warning").hidden = !inherited;
  policyFolders.parentElement.hidden = !svc || policyMode.value !== "folders";
  $("#runner-accounts").hidden =
    $("#runner-folder").parentElement.hidden =
    $("#manual-note").hidden =
      inherited;
  for (const o of $("#runner-hours").options)
    if (+o.value > 168 || o.value === "0") o.hidden = !svc;
  if (!svc && $("#runner-hours").selectedOptions[0].hidden)
    $("#runner-hours").value = "1";
  savePolicy.hidden = grace.parentElement.hidden =
    !editingService || editingService.until <= Date.now();
  $("#issue").disabled = !svc && !$("#runner-accounts input");
  updatePreview();
};
let clientRequest = 0;
function clearRunner() {
  clientRequest++;
  $("#client-panel").hidden = true;
  $("#client-list").replaceChildren();
  $("#client-filter").value = "all";
  $("#client-summary").textContent = "";
  $("#client-refresh").disabled = false;
  serviceEvents = [];
  previewNames = undefined;
  auditFilter.replaceChildren();
  accessPreview.replaceChildren();
  $("#audit-events").replaceChildren();
  $("#audit-summary").textContent = "";
  $("#service-audit").hidden = true;
  services = [];
  savePolicy.hidden = $("#policy-panel").hidden = true;
  policyFolders.replaceChildren();
  editingService = undefined;
  runnerType.disabled = false;
  $("#service-warning").hidden = true;
  $("#runner-folder").replaceChildren();
  $("#issue").textContent = "선택 계정용 토큰 발급";
  runner.hidden = true;
  $("#dashboard").hidden = !token;
  if (location.hash === "#tokens")
    history.replaceState(null, "", location.pathname);
  runnerForm.reset();
  $("#runner-token").value = "";
  $("#runner-result").hidden = true;
  $("#runner-accounts").replaceChildren();
  $("#runner-list").replaceChildren();
  runnerError.textContent = "";
}
let runnerBusy = false;
$("#runner-close").onclick = () => {
  clearRunner();
  $("#automation").focus();
};
function filterClients() {
  const filter = $("#client-filter").value;
  let count = 0;
  for (const row of $("#client-list").children) {
    row.hidden = filter !== "all" && !row.classList.contains(filter);
    if (!row.hidden) count++;
  }
  const counter = $("#client-count");
  if (counter) counter.textContent = "표시 " + count + "개";
}
$("#client-filter").onchange = filterClients;
function renderClients(rows) {
  const list = $("#client-list");
  list.replaceChildren();
  const reported = rows.filter((s) => s.client).length;
  $("#client-summary").textContent =
    `서비스 계정 ${rows.length}개 · 기기 보고 ${reported}개 · 조회 ${formatTime(Date.now())} · `;
  const count = element("span", "");
  count.id = "client-count";
  $("#client-summary").append(count);
  const modes = { auto: "자동", notify: "알림만", manual: "수동" };
  for (const s of rows) {
    const c = s.client;
    const item = element("article", "");
    const name = element("div", "");
    const expired = s.expired ?? s.until <= Date.now();
    const scope = s.all
      ? "전체 공개"
      : s.folders.length
        ? "폴더 상속"
        : "개별 지정";
    if (!c) item.classList.add("unreported");
    if (expired) item.classList.add("expired");
    name.append(
      element("strong", s.label),
      element("small", (expired ? "토큰 만료" : "토큰 유효") + " · " + scope),
    );
    const access = element("div", "");
    if (expired) {
      access.textContent = "접근 불가";
    } else if (!Array.isArray(s.aliases)) {
      access.textContent = "권한 정보 없음";
    } else if (!s.aliases.length) {
      item.classList.add("empty");
      access.textContent = "허용 계정 없음";
    } else {
      const details = element("details", "");
      details.append(
        element("summary", "허용 계정 " + s.aliases.length + "개"),
      );
      for (const alias of s.aliases) details.append(element("small", alias));
      access.append(details);
    }
    const client = element("div", "");
    client.append(
      element(
        "span",
        c
          ? (c.platform === "windows" ? "Windows" : "macOS") + " · " + c.version
          : "보고 없음",
      ),
      element("small", "마지막 보고 · " + formatTime(s.lastSeen)),
    );
    if (s.transition) {
      const { platform, version, at } = s.transition;
      const history = element("details", "");
      history.append(
        element("summary", "직전 버전 보고"),
        element(
          "small",
          (platform === "windows" ? "Windows" : "macOS") + " · " + version,
        ),
        element("small", "버전 변경 감지 · " + formatTime(at)),
      );
      client.append(history);
    }
    const update = element("div", "");
    const flags = [];
    const mismatch = c?.active && c.active !== c.version;
    if (mismatch) {
      flags.push("활성 버전 " + c.active + " · 실행 중인 MCP와 다름");
    }
    if (c?.result === "rollback") flags.push("이전 버전 복구");
    if (c?.result === "failed") flags.push("업데이트 확인 실패");
    if (c?.pending) flags.push("재시작 대기 " + c.pending);
    if (c?.available)
      flags.push(
        (c.security ? "보안 " : "") +
          (c.compatible === false ? "설치 필요 " : "새 버전 ") +
          c.available,
      );
    update.append(
      element(
        "span",
        flags.join(" · ") ||
          (c?.result === "checked" ? "확인 완료" : "확인 정보 없음"),
      ),
      element("small", c?.mode ? "업데이트 · " + modes[c.mode] : "정책 미보고"),
    );
    if (mismatch) {
      update.append(
        element("small", "Codex를 다시 시작하고 계정 목록을 조회하세요."),
      );
    }
    if (flags.length) {
      item.classList.add("attention");
      update.className = "client-attention";
    }
    item.append(name, access, client, update);
    list.append(item);
  }
  filterClients();
}
$("#client-refresh").onclick = async () => {
  const id = ++clientRequest;
  $("#client-refresh").disabled = true;
  try {
    const rows = await api("serviceList", { scope: "qa", includeAccess: true });
    if (id === clientRequest) renderClients(rows);
  } catch {
    if (id === clientRequest) {
      $("#client-list").replaceChildren();
      $("#client-summary").textContent = "기기 정보를 갱신하지 못했습니다.";
    }
  } finally {
    if (id === clientRequest) $("#client-refresh").disabled = false;
  }
};
function renderRunners() {
  clientRequest++;
  $("#client-refresh").disabled = false;
  $("#client-panel").hidden = !canService;
  if (canService) renderClients(services);
  const choices = $("#runner-accounts"),
    list = $("#runner-list");
  choices.replaceChildren();
  list.replaceChildren();
  const grants = new Map(
    services.map((s) => [
      s.id,
      {
        service: s,
        label: s.label + " · 원격 SDK · " + s.id.slice(0, 12),
        items: [
          s.all
            ? "전체 공개 계정"
            : s.folders.length
              ? "상속 · " + s.folders.join(", ")
              : "개별 선택",
          deadline(s.until),
          "최근 변경 " + formatTime(s.changed),
          "최근 전달 " + formatTime(s.lastUsed),
          ...(s.graceUntil > Date.now()
            ? ["이전 토큰 유효 " + formatTime(s.graceUntil)]
            : []),
        ],
      },
    ]),
  );
  $("#service-audit").hidden = !canService;
  const filter = auditFilter.value;
  const sources = new Map();
  for (const item of [...services, ...serviceEvents])
    if (!sources.has(item.id)) sources.set(item.id, item.label);
  auditFilter.replaceChildren(
    new Option("전체 기록", ""),
    ...Array.from(
      sources,
      ([id, label]) => new Option(label + " · " + id.slice(0, 12), id),
    ),
  );
  if (sources.has(filter)) auditFilter.value = filter;
  renderEvents();
  const batch = $("#runner-folder");
  policyFolders.replaceChildren(...folders.map((p) => new Option(p, p)));
  batch.replaceChildren(new Option("개별 선택", ""));
  for (const path of folders) batch.add(new Option(path, path));
  batch.onchange = () => {
    for (const box of choices.querySelectorAll("input"))
      box.checked = !!batch.value && matches(box.dataset.folder, batch.value);
  };
  for (const a of accounts.filter((a) => a.area === "qa" && a.mcpApproved)) {
    const label = element("label", ""),
      box = document.createElement("input");
    box.type = "checkbox";
    box.name = "entry";
    box.dataset.folder = a.folder ?? "";
    box.value = JSON.stringify({ name: a.name, revision: a.revision });
    label.append(
      box,
      element(
        "span",
        (a.folder ? a.folder + "/" : "") + a.name + " · " + a.login,
      ),
    );
    choices.append(label);
    for (const g of a.runners ?? []) {
      if (!grants.has(g.id))
        grants.set(g.id, {
          label: g.label + (g.remote ? " · 종료된 QA 권한" : " · 로컬"),
          items: [],
        });
      grants.get(g.id).items.push(a.name + " · " + deadline(g.until));
    }
  }
  if (!choices.children.length)
    choices.textContent =
      "먼저 계정에서 에이전트에 별칭과 주소 공개를 선택하세요.";
  runnerType.onchange();
  if (!grants.size)
    list.textContent = "등록된 서비스 계정이나 토큰이 없습니다.";
  for (const [id, g] of grants) {
    const button = element(
      "button",
      g.service ? "서비스 계정 폐기" : "토큰 폐기",
    );
    button.className = "danger";
    const panel = element("div", "");
    panel.className = "revoke-check";
    panel.hidden = true;
    const cancel = element("button", "취소");
    const confirm = element("button", "폐기 확정");
    confirm.className = "danger";
    const feedback = element("p", "");
    feedback.setAttribute("role", "alert");
    panel.append(
      element("strong", g.label),
      element(
        "p",
        g.service
          ? "이 서비스 계정의 토큰을 공유하는 모든 기기에서 볼트 접근이 중단됩니다. 기존 사이트 로그인은 유지됩니다."
          : "이 토큰의 볼트 접근 권한이 모두 사라집니다. 기존 사이트 로그인은 유지됩니다.",
      ),
      cancel,
      confirm,
      feedback,
    );
    button.onclick = () => {
      if (runnerBusy) return;
      for (const other of list.querySelectorAll(".revoke-check"))
        other.hidden = true;
      panel.hidden = false;
      cancel.focus();
    };
    cancel.onclick = () => {
      panel.hidden = true;
      button.focus();
    };
    confirm.onclick = async () => {
      if (runnerBusy || panel.hidden) return;
      const session = token;
      runnerBusy =
        confirm.disabled =
        cancel.disabled =
        $("#runner-close").disabled =
          true;
      try {
        await api("revokeRunner", {
          scope: "qa",
          id,
          generation: g.service?.generation,
        });
        if (token !== session) return;
        $("#runner-token").value = "";
        $("#runner-result").hidden = true;
        if (editingService?.id === id) {
          clearRunner();
          await refresh();
          return;
        }
        await reloadServices();
        await refresh();
        renderRunners();
      } catch (error) {
        feedback.textContent = error.stale
          ? error.message
          : "폐기 결과를 확인할 수 없습니다. 다시 열어 확인하세요.";
      } finally {
        runnerBusy = cancel.disabled = $("#runner-close").disabled = false;
      }
    };
    list.append(
      element("strong", g.label),
      element("p", g.items.join(" / ") || "활성 권한 없음"),
      button,
      panel,
    );
    if (g.service) {
      const edit = element("button", "권한 변경 · 토큰 교체");
      edit.onclick = () => {
        if (runnerBusy) return;
        for (const other of list.querySelectorAll(".revoke-check"))
          other.hidden = true;
        editingService = g.service;
        runnerForm.hidden = false;
        $("#runner-token").value = "";
        $("#runner-result").hidden = true;
        runnerType.value = "service";
        runnerType.disabled = true;
        grace.checked = false;
        policyMode.value = g.service.all
          ? "all"
          : g.service.folders.length
            ? "folders"
            : "manual";
        for (const o of policyFolders.options)
          o.selected = g.service.folders.includes(o.value);
        runnerType.onchange();
        $("#runner-label").value = g.service.label;
        $("#issue").textContent = "새 토큰으로 교체";
        batch.value = "";
        for (const box of choices.querySelectorAll("input")) {
          const name = JSON.parse(box.value).name;
          box.checked = accounts.some(
            (a) =>
              a.area === "qa" &&
              a.name === name &&
              a.runners?.some((r) => r.id === id && !r.inherited),
          );
        }
        updatePreview();
        $("#runner-label").focus();
      };
      list.append(edit);
    }
  }
}
async function reloadServices() {
  [services, serviceEvents] = canService
    ? await Promise.all([
        api("serviceList", { scope: "qa", includeAccess: true }),
        api("serviceHistory", { scope: "qa" }),
      ])
    : [[], []];
}
$("#automation").onclick = async () => {
  if (!token || !runner.hidden || $("#automation").hidden) return;
  const session = token;
  $("#automation").disabled = true;
  try {
    if (!(await refresh()))
      throw Error(
        "계정 권한을 불러오지 못했습니다. 계정 관리에서 다시 열어 주세요.",
      );
    if (token !== session) return;
    await reloadServices();
    runnerForm.hidden = false;
    renderRunners();
  } catch (error) {
    if (token !== session) return;
    runnerError.textContent = error.message;
    runnerForm.hidden = true;
  } finally {
    $("#automation").disabled = false;
  }
  $("#dashboard").hidden = true;
  runner.hidden = false;
  history.replaceState(null, "", "#tokens");
  $("#token-page h1").focus();
};
runnerForm.onsubmit = async (e) => {
  e.preventDefault();
  const svc = runnerType.value === "service",
    keepToken = e.submitter === savePolicy;
  const inherited = svc && policyMode.value !== "manual";
  const selected =
    svc && policyMode.value === "folders"
      ? Array.from(policyFolders.selectedOptions, (o) => o.value)
      : [];
  if (
    svc &&
    policyMode.value === "folders" &&
    (!selected.length || selected.length > 32)
  ) {
    runnerError.textContent = "폴더를 1~32개 선택하세요.";
    return;
  }
  const entries = inherited
    ? []
    : new FormData(runnerForm).getAll("entry").map((v) => JSON.parse(v));
  if ((!svc && !entries.length) || entries.length > 32) {
    runnerError.textContent = "계정을 1~32개 선택하세요.";
    return;
  }
  const password = $("#runner-password").value;
  $("#runner-password").value = "";
  runnerError.textContent = "";
  if (runnerBusy) return;
  savePolicy.disabled = $("#runner-close").disabled = runnerBusy = true;
  $("#issue").disabled = true;
  try {
    const result = await api(
      runnerType.value === "service" ? "issueService" : "issueRunner",
      {
        scope: "qa",
        id: editingService?.id,
        generation: editingService?.generation,
        keepToken,
        previewNames: inherited ? previewNames : undefined,
        folders: selected,
        all: svc && policyMode.value === "all",
        grace: !keepToken && !grace.parentElement.hidden && grace.checked,
        label: $("#runner-label").value,
        hours: Number($("#runner-hours").value),
        password,
        entries,
      },
    );
    if (!runner.hidden) {
      runnerForm.hidden = true;
      if (keepToken) {
        clearRunner();
        await refresh();
        $("#notice").textContent =
          "토큰과 만료일을 유지하고 접근 권한을 저장했습니다.";
        return;
      }
      $("#runner-token").value = result.token;
      $("#runner-result").hidden = false;
      $("#runner-token").select();
    }
    await refresh();
    if (!runner.hidden) {
      await reloadServices();
      renderRunners();
    }
  } catch (error) {
    runnerError.textContent = error.stale
      ? error.message
      : "처리할 수 없습니다. 관리 비밀번호와 변경 사항을 확인하세요. 유예는 같은 권한으로 교체할 때만 가능합니다.";
  } finally {
    $("#issue").disabled = false;
    savePolicy.disabled = $("#runner-close").disabled = runnerBusy = false;
  }
};

async function unlock(session) {
  watchSession = setInterval(checkSession, 30000);
  $("#change").hidden = !session.canChangePassword;
  canService = !!session.canService;
  runnerType.querySelector('[value="service"]').hidden = !canService;
  $("#automation").hidden = !session.canArchive;
  $("#archives").hidden = !session.canArchive;
  $("#connections").hidden = !session.canConnect;
  $("#dashboard h1").textContent = session.label + " 계정 관리";
  const remaining = Math.min(900000, session.remaining);
  if (!(remaining > 0)) return lock("세션이 만료되었습니다.");
  expiresAt = Date.now() + remaining;
  updateExpiry();
  countdown = setInterval(updateExpiry, 1000);
  $("#expiry").hidden = false;
  timer = setTimeout(() => lock("세션이 만료되었습니다."), remaining);
  auth.hidden = true;
  $("#dashboard").hidden = $("#logout").hidden = false;
  scopes = session.scopes ?? [];
  scope = scopes[0];
  $("#dashboard h1").textContent = "계정 관리";
  $("#policy").textContent =
    "공개를 허용한 계정에는 서비스 계정의 전체 및 폴더 상속 권한이 적용됩니다.";
  for (const id of ["storage", "archive-area"])
    $("#" + id).replaceChildren(...scopes.map((k) => new Option(areas[k], k)));
  await refresh();
  if (session.canService && pairId) pairDialog.showModal();
  else if (session.canConnect && connectionRequest)
    await remoteDialog(connectionRequest);
  else if (draft && draft.until > Date.now()) startDraft(draft.login);
  else if (session.canArchive && location.hash === "#tokens")
    await $("#automation").onclick();
  draft = undefined;
}
async function resume() {
  let saved;
  try {
    saved = sessionStorage.getItem(storageKey);
  } catch {
    return;
  }
  if (!saved) return;
  if (
    performance.getEntriesByType("navigation")[0]?.type !== "reload" ||
    !/^[a-f0-9]{64}$/.test(saved)
  ) {
    remember(null);
    return;
  }
  auth.hidden = true;
  token = saved;
  try {
    await unlock(await api("resume"));
  } catch {
    lock("관리 세션이 끝났습니다. 다시 로그인하세요.");
  }
}
window.addEventListener("pageshow", (e) => {
  if (e.persisted) lock("관리 화면에 다시 로그인하세요.");
});
resume();
