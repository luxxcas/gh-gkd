/* Offscreen document: performs clipboard writes requested by the service worker. */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== "OFFSCREEN_COPY") return undefined;
  navigator.clipboard.writeText(message.text || "").then(
    () => sendResponse(true),
    () => sendResponse(false)
  );
  return true;
});
