// Initial approval starts with a toolbar gesture.
chrome.action.onClicked.addListener(async (tab) => {
  await chrome.windows.create({
    type: "popup",
    width: 420,
    height: 590,
    url: chrome.runtime.getURL("login.html#" + tab.id),
  });
});
