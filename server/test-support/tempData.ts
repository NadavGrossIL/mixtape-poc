// Import this in a test that uses spotify.ts: the search cache then lives in a
// temporary folder, not in the developer's own server/.search-cache.json.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixtape-data-"));
process.env.DATA_DIR = dir;
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
