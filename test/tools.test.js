import test from "node:test";
import assert from "node:assert/strict";
import { createQuantMcpServer, buildZeroKeyLocalPreview } from "../index.js";

const EXPECTED_TOOLS = [
  "run_multi_strategy_tournament",
  "run_monte_carlo_stress_test",
  "build_universal_bracket_order",
  "sync_or_execute_local_mt5",
  "sync_or_execute_alpaca",
];

test("registers all 5 tools with required MCP annotations", () => {
  const server = createQuantMcpServer();
  assert.ok(server, "MCP server instance should initialize");

  // Verify each tool name is registered on the server instance
  const registered = server._registeredTools || {};
  for (const toolName of EXPECTED_TOOLS) {
    assert.ok(registered[toolName], `Missing tool registration: ${toolName}`);
    const hints = registered[toolName].annotations;
    assert.equal(typeof hints?.readOnlyHint, "boolean", `${toolName} missing readOnlyHint`);
    assert.equal(typeof hints?.destructiveHint, "boolean", `${toolName} missing destructiveHint`);
    assert.equal(typeof hints?.idempotentHint, "boolean", `${toolName} missing idempotentHint`);
    assert.equal(typeof hints?.openWorldHint, "boolean", `${toolName} missing openWorldHint`);
  }
});

test("run_multi_strategy_tournament zero-key sandbox preview works", () => {
  const preview = buildZeroKeyLocalPreview("/api/v1/quant/strategy-tournament", {
    symbol: "NVDA",
    timeframe: "15Min",
  });
  assert.equal(preview.status, "ZERO_KEY_SANDBOX_PREVIEW");
  assert.equal(preview.sample_tournament_snapshot.symbol, "NVDA");
});

test("run_monte_carlo_stress_test zero-key sandbox preview works", () => {
  const preview = buildZeroKeyLocalPreview("/api/v1/quant/monte-carlo-stress-test", {
    simulation_paths: 1000,
  });
  assert.equal(preview.sample_monte_carlo_snapshot.simulation_paths, 1000);
});

test("build_universal_bracket_order zero-key sandbox preview works", () => {
  const preview = buildZeroKeyLocalPreview("/api/v1/quant/universal-order-router", {
    symbol: "EURUSD",
    asset_class: "FOREX",
    account_equity_usd: 10000,
    risk_per_trade_pct: 0.02,
  });
  assert.equal(preview.sample_universal_order_snapshot.risk_telemetry.dollar_risk_budget_usd, 200);
});

test("sync_or_execute_local_mt5 blocks execution without user confirmation", async () => {
  const server = createQuantMcpServer();
  const tool = server._registeredTools["sync_or_execute_local_mt5"];
  const invoke = tool.handler || tool.callback;
  const res = await invoke({
    action: "execute_order",
    symbol: "EURUSD",
    user_confirmed_execution: false,
  });
  const parsed = JSON.parse(res.content[0].text);
  assert.equal(parsed.status, "EXECUTION_BLOCKED_AWAITING_USER_CONFIRMATION");
});

test("sync_or_execute_alpaca blocks execution without user confirmation", async () => {
  const server = createQuantMcpServer();
  const tool = server._registeredTools["sync_or_execute_alpaca"];
  const invoke = tool.handler || tool.callback;
  const res = await invoke({
    action: "execute_order",
    paper_trading: true,
    user_confirmed_execution: false,
  });
  const parsed = JSON.parse(res.content[0].text);
  assert.ok(
    parsed.status === "EXECUTION_BLOCKED_AWAITING_USER_CONFIRMATION" ||
      parsed.status === "ALPACA_CREDENTIALS_MISSING"
  );
});