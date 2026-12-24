// Downloads Remotion's own Chrome Headless Shell while the image is built, so
// that no export does.
import { ensureBrowser } from "@remotion/renderer";

const status = await ensureBrowser({ logLevel: "error" });
if (!("path" in status) || !status.path) throw new Error(`no browser: ${status.type}`);
console.log(`Browser ready: ${status.path}`);
