export function loginForm({ expected, pair }) {
  if (
    window !== top ||
    location.protocol !== "https:" ||
    location.href !== expected ||
    location.href !== location.origin + location.pathname
  )
    return false;
  const fields = [...document.querySelectorAll("input")].filter(
    (e) => !e.disabled && !e.readOnly && e.getClientRects().length && e.name,
  );
  const passwords = fields.filter((e) => e.type === "password");
  const password = passwords[0],
    form = password?.form;
  if (
    passwords.length !== 1 ||
    password.autocomplete === "new-password" ||
    !(form instanceof HTMLFormElement)
  )
    return false;
  const names = fields.filter(
    (e) => e.form === form && ["email", "text"].includes(e.type),
  );
  const passwordOnly = names.length === 0;
  if (passwordOnly) {
    // Require a positive sign-in signal, even for unnamed or disabled controls.
    if (
      password.autocomplete !== "current-password" ||
      getComputedStyle(password).visibility !== "visible" ||
      [...form.elements].some(
        (e) =>
          e !== password &&
          e.matches("input,textarea,select") &&
          !["hidden", "submit", "button", "reset"].includes(e.type),
      )
    )
      return false;
  } else if (names.length !== 1 || names[0].name === password.name)
    return false;
  const action = new URL(
    form.getAttribute("action") || location.href,
    document.baseURI,
  );
  if (
    form.getAttribute("method")?.toLowerCase() !== "post" ||
    action.origin !== location.origin ||
    action.username ||
    action.password ||
    !["", "_self"].includes(form.getAttribute("target") || "") ||
    document.querySelector("base[target]")
  )
    return false;
  if (!pair) return true;
  if (
    pair.login !== expected ||
    typeof pair.user !== "string" ||
    (pair.user === "") !== passwordOnly ||
    !pair.pass
  )
    return false;
  try {
    if (!passwordOnly) names[0].value = pair.user;
    password.value = pair.pass;
    HTMLFormElement.prototype.submit.call(form);
    return true;
  } finally {
    if (!passwordOnly) names[0].value = "";
    password.value = "";
  }
}

export const vaultOrigin = null;
export async function post(data) {
  if (!vaultOrigin) throw Error("Configure a vault origin first");
  const r = await fetch(vaultOrigin + "/autofill", {
    method: "POST",
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!r.ok) throw Object.assign(Error("Not approved"), { status: r.status });
  return r.json();
}
export async function inspect(tabId, login) {
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId },
    func: loginForm,
    args: [{ expected: login }],
  });
  if (probe?.result !== true || !probe.documentId) throw Error();
  return { tabId, documentIds: [probe.documentId] };
}
export async function submit(target, login, pair) {
  const [result] = await chrome.scripting.executeScript({
    target,
    func: loginForm,
    args: [{ expected: login, pair }],
  });
  if (!result?.result) throw Error();
}
