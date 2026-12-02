import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

function findAntigravityConfigPath(home) {
  const newPath = path.join(home, ".gemini", "config", "mcp_config.json");
  const legacyPath = path.join(home, ".gemini", "antigravity", "mcp_config.json");

  if (fs.existsSync(newPath)) return newPath;
  if (fs.existsSync(legacyPath)) return legacyPath;

  // Default to the current standard path if neither exists yet
  return newPath;
}

function findClaudeConfigPath(home, appData, localAppData) {
  if (process.platform === "darwin") {
    return path.join(
      home,
      "Library",
      "Application Support",
      "Claude",
      "claude_desktop_config.json"
    );
  }

  // 1. Check newer Windows MSIX/Claude-Data path (e.g., AppData\Local\Claude-Data\claude_*)
  const claudeDataDir = path.join(localAppData, "Claude-Data");
  if (fs.existsSync(claudeDataDir)) {
    const match = fs
      .readdirSync(claudeDataDir, { withFileTypes: true })
      .find((d) => d.isDirectory() && d.name.startsWith("claude_"));
    if (match) {
      return path.join(claudeDataDir, match.name, "claude_desktop_config.json");
    }
  }

  // 2. Check legacy Microsoft Store Packages path
  const packagesDir = path.join(localAppData, "Packages");
  if (fs.existsSync(packagesDir)) {
    const pkg = fs
      .readdirSync(packagesDir, { withFileTypes: true })
      .find((d) => d.isDirectory() && d.name.startsWith("Claude_"));
    if (pkg) {
      return path.join(
        packagesDir,
        pkg.name,
        "LocalCache",
        "Roaming",
        "Claude",
        "claude_desktop_config.json"
      );
    }
  }

  // 3. Fallback to standard Windows installer path
  return path.join(appData, "Claude", "claude_desktop_config.json");
}

function getClientPaths() {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
  const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");

  return {
    claude: findClaudeConfigPath(home, appData, localAppData),
    cursor: path.join(home, ".cursor", "mcp.json"),
    gemini: path.join(home, ".gemini", "settings.json"),
    antigravity: findAntigravityConfigPath(home),
  };
}

function upsertMcpConfig(filePath, serverEntry) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  let config = {};
  if (fs.existsSync(filePath)) {
    try {
      config = JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
      throw new Error(`Could not parse existing JSON at ${filePath}. Please check for syntax errors.`);
    }
  }

  config.mcpServers = config.mcpServers || {};
  config.mcpServers["universal-quant-tournament"] = serverEntry;

  fs.writeFileSync(filePath, JSON.stringify(config, null, 2), "utf8");
}

export async function runInitWizard() {
  const rl = readline.createInterface({ input, output });

  console.log("Which client(s) would you like to configure?");
  console.log("  1) Claude Desktop");
  console.log("  2) Cursor");
  console.log("  3) Gemini CLI");
  console.log("  4) Antigravity");
  console.log("  5) All of the above\n");

  const choice = (await rl.question("Enter 1, 2, 3, 4, or 5 [default: 5]: ")).trim() || "5";

  console.log("\nAPI Key (Optional):");
  console.log("  • Press ENTER to start immediately in Free 48-Hour Delayed Preview Mode.");
  console.log("  • Or paste your Molir Forge (mf_live_...) or RapidAPI key for live real-time data.\n");

  const rawKey = (await rl.question("API Key [press Enter for Free Preview]: ")).trim();
  rl.close();

  const env = {};
  if (rawKey.startsWith("mf_live_")) {
    env.MOLIR_API_KEY = rawKey;
  } else if (rawKey.length > 0) {
    env.RAPIDAPI_KEY = rawKey;
  }

  const serverEntry = {
    command: "npx",
    args: ["-y", "universal-quant-tournament-mcp"],
    ...(Object.keys(env).length > 0 ? { env } : {}),
  };

  const paths = getClientPaths();
  const targets =
    choice === "1" ? [["Claude Desktop", paths.claude]] :
    choice === "2" ? [["Cursor", paths.cursor]] :
    choice === "3" ? [["Gemini CLI", paths.gemini]] :
    choice === "4" ? [["Antigravity", paths.antigravity]] :
    [
      ["Claude Desktop", paths.claude],
      ["Cursor", paths.cursor],
      ["Gemini CLI", paths.gemini],
      ["Antigravity", paths.antigravity],
    ];

  console.log("");
  for (const [name, filePath] of targets) {
    try {
      upsertMcpConfig(filePath, serverEntry);
      console.log(`✔ Configured ${name} -> ${filePath}`);
    } catch (err) {
      console.error(`✖ Skipped ${name}: ${err.message}`);
    }
  }

  console.log(
    `\nMode: ${rawKey ? "LIVE REAL-TIME DATA" : "FREE 48-HOUR DELAYED PREVIEW (no key required)"}`
  );
  console.log("Restart your AI client and ask: \"Run a quant strategy tournament on NVDA\"\n");
}