import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// No incremental cache: v1 pages are static or rendered per request.
export default defineCloudflareConfig();
