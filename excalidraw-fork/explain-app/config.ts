const root = document.getElementById("root");
const view = root?.ownerDocument.defaultView;
if (!view) {
  throw new Error("Missing browser window.");
}
view.EXCALIDRAW_ASSET_PATH = "/";
view.EXCALIDRAW_DISABLE_FONT_FALLBACK = true;
