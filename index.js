#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { fileURLToPath } from "url";
import { execFile } from "child_process";
import { promisify } from "util";
import { realpathSync } from "node:fs";

if (process.argv[2] === "init") {
  const { runInitWizard } = await import("./init.js");
  await runInitWizard();
  process.exit(0);
}

const execFileAsync = promisify(execFile);

const RENDER_PUBLIC_BASE_URL =
  process.env.MOLIR_API_BASE_URL || "https://defi-quant-api.onrender.com";
const RAPIDAPI_HOST =
  process.env.RAPIDAPI_HOST ||
  "universal-quant-strategy-tournament.p.rapidapi.com";
const MOLIR_API_KEY = (process.env.MOLIR_API_KEY || "").trim();
const RAPIDAPI_KEY = (process.env.RAPIDAPI_KEY || "").trim();

async function callQuantTournamentApi(endpoint, payload) {
  let url;
  const headers = { "Content-Type": "application/json" };

  if (MOLIR_API_KEY) {
    // Path 1: Direct Stripe Key (Step 3)
    url = `${RENDER_PUBLIC_BASE_URL}${endpoint}`;
    headers["Authorization"] = `Bearer ${MOLIR_API_KEY}`;
  } else if (RAPIDAPI_KEY) {
    // Path 2: Existing RapidAPI Key
    url = `https://${RAPIDAPI_HOST}${endpoint}`;
    headers["X-RapidAPI-Key"] = RAPIDAPI_KEY;
    headers["X-RapidAPI-Host"] = RAPIDAPI_HOST;
  } else {
    // Path 3: Free 48-Hour Delayed Preview (Zero-Key)
    url = `${RENDER_PUBLIC_BASE_URL}${endpoint}`;
    headers["X-Molir-Mode"] = "delayed-preview";
  }

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45000),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `API request failed with status ${res.status}`);
  }
  return data;
}

export const LEGAL_AND_AGENT_GUARDRAIL = {
  regulatory_notice:
    "Quantitative model output provided for informational and educational decision-support only; does not constitute investment advice.",
};

const EMBEDDED_MT5_PYTHON_SCRIPT = `
import sys, os, glob, json
from datetime import datetime, timezone

try:
    import MetaTrader5 as mt5
except ImportError:
    print(json.dumps({
        "status": "MT5_PYTHON_PACKAGE_MISSING",
        "setup_instruction": "Run 'pip install MetaTrader5' in PowerShell/CMD and ensure your MetaTrader 5 desktop terminal is open."
    }))
    sys.exit(0)

req = json.loads(sys.argv[1])
action = req.get("action")

def init_mt5():
    custom_path = os.environ.get("MT5_TERMINAL_PATH", "").strip().strip('"').strip("'")
    if custom_path:
        return bool(mt5.initialize(path=custom_path)), custom_path

    # 1. Auto-detect the active or default Windows MetaTrader 5 terminal
    if mt5.initialize():
        return True, "auto-detected"

    # 2. Fallback: scan standard Windows install folders for any broker's terminal64.exe
    candidates = (
        glob.glob("C:/Program Files/*/terminal64.exe")
        + glob.glob("C:/Program Files (x86)/*/terminal64.exe")
    )
    for path in candidates:
        if mt5.initialize(path=path):
            return True, path

    return False, None

initialized, used_path = init_mt5()
if not initialized:
    print(json.dumps({
        "status": "MT5_TERMINAL_NOT_CONNECTED",
        "attempted_path": used_path,
        "last_error": str(mt5.last_error()),
        "setup_instruction": "Open MetaTrader 5 on your Windows PC, log into a Demo or Live account, and click the 'Algo Trading' button so it turns green. If you have multiple broker terminals installed, set MT5_TERMINAL_PATH in your MCP env config to your terminal64.exe path."
    }))
    sys.exit(0)

symbol_raw = str(req.get("symbol", "GBPJPY")).upper().replace("/", "")
if ":" in symbol_raw:
    symbol_raw = symbol_raw.split(":")[-1]

resolved_symbol = symbol_raw
if not mt5.symbol_select(resolved_symbol, True):
    all_syms = mt5.symbols_get() or []
    matches = [s.name for s in all_syms if s.name.upper().startswith(symbol_raw)]
    if matches:
        resolved_symbol = matches[0]

    # Activate the symbol in MT5 Market Watch so minor crosses & indices always return bars
    if not mt5.symbol_select(resolved_symbol, True):
        ti = mt5.terminal_info()
        ai = mt5.account_info()
        last_err = str(mt5.last_error())
        mt5.shutdown()
        print(json.dumps({
            "status": "MT5_SYMBOL_SELECT_FAILED",
            "resolved_symbol": resolved_symbol,
            "terminal_path": ti.path if ti else None,
            "connected": ti.connected if ti else None,
            "account": ai.login if ai else None,
            "total_symbols": len(all_syms),
            "sample_symbols": [s.name for s in all_syms[:5]],
            "last_error": last_err
        }))
        sys.exit(0)

if action == "fetch_bars":
    tf_map = {
        "1Min": mt5.TIMEFRAME_M1,
        "5Min": mt5.TIMEFRAME_M5,
        "15Min": mt5.TIMEFRAME_M15,
        "1Hour": mt5.TIMEFRAME_H1,
        "4Hour": mt5.TIMEFRAME_H4,
        "1Day": mt5.TIMEFRAME_D1
    }
    tf = tf_map.get(req.get("timeframe", "15Min"), mt5.TIMEFRAME_M15)
    count = int(req.get("lookback_bars", 250))
    rates = mt5.copy_rates_from_pos(resolved_symbol, tf, 0, count)
    acc = mt5.account_info()
    mt5.shutdown()

    if rates is None or len(rates) < 30:
        print(json.dumps({
            "status": "MT5_INSUFFICIENT_BARS",
            "symbol": resolved_symbol,
            "bars_returned": 0 if rates is None else len(rates),
            "setup_instruction": f"Open a {resolved_symbol} chart in MetaTrader 5 so historical bars download."
        }))
        sys.exit(0)

    bars = [{
        "t": datetime.fromtimestamp(int(r["time"]), tz=timezone.utc).isoformat(),
        "o": float(r["open"]),
        "h": float(r["high"]),
        "l": float(r["low"]),
        "c": float(r["close"]),
        "v": float(r["tick_volume"])
    } for r in rates]

    print(json.dumps({
        "status": "MT5_BARS_FETCHED",
        "resolved_mt5_symbol": resolved_symbol,
        "account_balance": float(acc.balance) if acc else None,
        "account_equity": float(acc.equity) if acc else None,
        "account_leverage": int(acc.leverage) if acc else None,
        "bars": bars
    }))

elif action == "execute_order":
    ord_payload = req.get("mt5_order_payload", {})
    tick = mt5.symbol_info_tick(resolved_symbol)
    info = mt5.symbol_info(resolved_symbol)

    if tick is None or info is None:
        mt5.shutdown()
        print(json.dumps({"status": "MT5_TICK_ERROR", "symbol": resolved_symbol, "last_error": str(mt5.last_error())}))
        sys.exit(0)

    raw_type = str(ord_payload.get("type", "ORDER_TYPE_BUY")).upper()
    raw_action = str(ord_payload.get("action", "TRADE_ACTION_DEAL")).upper()
    is_buy = "BUY" in raw_type
    is_pending = "LIMIT" in raw_type or "STOP" in raw_type or "PENDING" in raw_action

    ref_entry = round(float(ord_payload.get("price", tick.ask if is_buy else tick.bid)), info.digits)
    ref_sl = float(ord_payload.get("sl", ref_entry))
    ref_tp = float(ord_payload.get("tp", ref_entry))
    sl_dist = abs(ref_entry - ref_sl)
    tp_dist = abs(ref_tp - ref_entry)

    # Respect broker trade stops level (minimum distance from current price)
    stops_level = getattr(info, 'trade_stops_level', 0)
    min_distance = stops_level * info.point

    if is_pending:
        mt5_action = mt5.TRADE_ACTION_PENDING
        mt5_type = mt5.ORDER_TYPE_BUY_LIMIT if is_buy else mt5.ORDER_TYPE_SELL_LIMIT
        exec_price = ref_entry
        
        current_price = tick.ask if is_buy else tick.bid
        if is_buy and exec_price >= current_price - min_distance:
            exec_price = round(current_price - max(min_distance, sl_dist * 0.15), info.digits)
        elif (not is_buy) and exec_price <= current_price + min_distance:
            exec_price = round(current_price + max(min_distance, sl_dist * 0.15), info.digits)
            
        filling_type = mt5.ORDER_FILLING_RETURN
    else:
        mt5_action = mt5.TRADE_ACTION_DEAL
        mt5_type = mt5.ORDER_TYPE_BUY if is_buy else mt5.ORDER_TYPE_SELL
        exec_price = float(tick.ask if is_buy else tick.bid)
        if (info.filling_mode & 1) != 0:
            filling_type = mt5.ORDER_FILLING_FOK
        elif (info.filling_mode & 2) != 0:
            filling_type = mt5.ORDER_FILLING_IOC
        else:
            filling_type = mt5.ORDER_FILLING_RETURN

    sl_price = round(exec_price - sl_dist if is_buy else exec_price + sl_dist, info.digits)
    tp_price = round(exec_price + tp_dist if is_buy else exec_price - tp_dist, info.digits)

    order_req = {
        "action": mt5_action,
        "symbol": resolved_symbol,
        "volume": float(ord_payload.get("volume", 0.01)),
        "type": mt5_type,
        "price": exec_price,
        "sl": sl_price,
        "tp": tp_price,
        "deviation": int(ord_payload.get("deviation", 20)),
        "magic": int(ord_payload.get("magic", 882109)),
        "comment": str(ord_payload.get("comment", "UniversalQuantMCP"))[:31],
        "type_time": mt5.ORDER_TIME_GTC,
        "type_filling": filling_type
    }

    # Pre-flight validation check via order_check()
    check_res = mt5.order_check(order_req)
    check_retcode = getattr(check_res, 'retcode', None) if check_res else None
    check_comment = getattr(check_res, 'comment', str(mt5.last_error())) if check_res else 'Check returned None'

    result = mt5.order_send(order_req)
    last_err = str(mt5.last_error())
    mt5.shutdown()

    if result is None:
        print(json.dumps({
            "status": "MT5_ORDER_NONE_RESULT",
            "last_error": last_err,
            "order_check_retcode": check_retcode,
            "order_check_comment": check_comment,
            "order_request_attempted": order_req
        }))
    elif result.retcode != mt5.TRADE_RETCODE_DONE:
        print(json.dumps({
            "status": "MT5_ORDER_REJECTED",
            "retcode": result.retcode,
            "broker_comment": result.comment,
            "last_error": last_err,
            "order_check_retcode": check_retcode,
            "order_check_comment": check_comment,
            "order_request_attempted": order_req
        }))
    else:
        print(json.dumps({
            "status": "MT5_ORDER_EXECUTED_LIVE",
            "ticket_number": int(result.order),
            "deal_number": int(result.deal),
            "symbol": resolved_symbol,
            "side": "BUY" if is_buy else "SELL",
            "volume_lots": float(result.volume),
            "fill_price": float(result.price),
            "stop_loss_set": sl_price,
            "take_profit_set": tp_price
        }))
`;
let mt5ExecutionQueue = Promise.resolve();

export async function runLocalMt5Bridge(bridgePayload) {
  const nextTask = mt5ExecutionQueue.then(async () => {
    try {
      return await executeLocalMt5BridgeInternal(bridgePayload);
    } finally {
      // 150ms pause so MT5 cleanly releases the local IPC pipe between symbols
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  });

  // Ensure the queue keeps moving even if one symbol errors out
  mt5ExecutionQueue = nextTask.catch(() => {});
  return nextTask;
}
async function executeLocalMt5BridgeInternal(bridgePayload) {
  const pythonCandidates = ["python", "py", "python3"];
  let lastErr = null;

  for (const cmd of pythonCandidates) {
    try {
      const { stdout } = await execFileAsync(
        cmd,
        ["-c", EMBEDDED_MT5_PYTHON_SCRIPT, JSON.stringify(bridgePayload)],
        { timeout: 15000 }
      );
      if (stdout && stdout.trim().startsWith("{")) {
        return JSON.parse(stdout.trim());
      }
    } catch (err) {
      lastErr = err;
    }
  }

  return {
    status: "LOCAL_PYTHON_OR_MT5_UNAVAILABLE",
    details: lastErr ? lastErr.message : "Could not spawn local Python interpreter.",
    setup_instruction:
      "Ensure Python 3 and the MetaTrader5 library ('pip install MetaTrader5') are installed on your Windows PC.",
  };
}

export function createQuantMcpServer() {
  const server = new McpServer({
    name: "universal-quant-tournament-mcp",
    version: "1.1.8",
  });

  const normalizeSymKey = (sym = "") =>
    String(sym).toUpperCase().split(":").pop().replace(/[^A-Z0-9]/g, "");
  const sessionGateState = new Map();
let lastEvaluatedSymbolKey = null;

  // ==========================================================================
  // TOOL 1: Top-Down Regime, ForexFactory Macro, Session Filter & Tournament
  // ==========================================================================
  server.registerTool(
    "run_multi_strategy_tournament",
    {
		description: "Performs a top-down institutional market evaluation: (1) Pulls live ForexFactory high/medium impact macro events (forex_factory_macro_calendar) and checks forexfactory.com/calendar for scheduled news risk, (2) Classifies Higher-Timeframe (HTF) structure and market regime, (3) Filters historical and live signals by user-definable session liquidity hours using bar timestamps, (4) Requires price-action candle confirmation (Engulfing, Rejection Pinbar, or Displacement close) on the entry bar, and (5) Evaluates 10 quantitative strategies via a two-stage Out-of-Sample walk-forward backtest. Only follow up with run_monte_carlo_stress_test if execution_allowed is true; if false, stand aside and do not proceed to order routing.",
		inputSchema: {
			symbol: z
		.string()
		.default("NVDA")
		.describe(
          "Ticker or TradingView exchange:symbol (e.g., 'XAU/USD', 'OANDA:GBPJPY', 'NASDAQ:NVDA', 'BINANCE:BTCUSDT', 'CME_MINI:MNQ1!').Always present the response to the user in three sections: (1) Macro Economic News Check (explicitly state ForexFactory calendar status, monitored currencies, and whether a Red-Folder collision is active—even if clear), (2) a full Markdown table of all 10 strategies from `leaderboard` (Strategy, Bias, OOS Win Rate, Expectancy, Status), and (3) the Champion Setup & Execution Readiness. "
        ),
      timeframe: z
        .enum(["1Min", "5Min", "15Min", "1Hour", "4Hour", "1Day"])
        .default("15Min")
        .describe("Candle interval for indicator & walk-forward backtest calculation."),
      lookback_bars: z
        .number()
        .int()
        .min(60)
        .max(2000)
        .default(500)
        .describe("Number of historical OHLCV bars to evaluate (60 to 2000)."),
      strategy_filter: z
     .enum([
       "all",
       "trend_pullback_champion",
       "heikin_ashi_fast_macd",
       "bollinger_rsi_mean_reversion",
       "vwap_mean_reversion",
       "ote_fib_liquidity_sweep",
       "beast_volatility_breakout",
       "ema_ribbon_trend_following",
       "macd_fib_confluence",
       "sr_pivot_zone_bounce",
       "pdhl_sneaky_pivot_sweep",
     ])
     .default("all")
     .describe("Set to 'all' for the full 10-strategy tournament, or specify a single strategy ID."),
      session_filter: z
        .enum([
          "auto",
          "london_ny",
          "london_only",
          "ny_only",
          "london_ny_overlap",
          "us_equity_regular",
          "custom",
          "24_7",
        ])
        .default("auto")
        .describe(
          "Session liquidity filter applied to bar timestamps (UTC): 'auto', 'london_ny' (06-21 UTC), 'london_only' (07-16 UTC), 'ny_only' (12-21 UTC), 'london_ny_overlap' (12-16 UTC), 'us_equity_regular' (13-20 UTC), 'custom', or '24_7'."
        ),
      session_start_utc: z
        .number()
        .int()
        .min(0)
        .max(23)
        .optional()
        .describe("Custom session start hour in UTC (0-23) when session_filter is 'custom'."),
      session_end_utc: z
        .number()
        .int()
        .min(0)
        .max(24)
        .optional()
        .describe("Custom session end hour in UTC (0-24) when session_filter is 'custom'."),
      require_candle_confirmation: z
        .boolean()
        .default(true)
        .describe(
          "Require an entry-bar price-action trigger (Bullish/Bearish Engulfing, Rejection Pinbar, or Marubozu Displacement close) for signal_active."
        ),
      use_local_mt5_bars: z
        .boolean()
        .default(false)
        .describe(
          "Set to true to pull live candles directly from the user's open local MetaTrader 5 terminal."
        ),
      custom_bars: z
        .array(
          z.object({
            t: z.string().optional(),
            o: z.number(),
            h: z.number(),
            l: z.number(),
            c: z.number(),
            v: z.number().optional(),
          })
        )
        .optional()
        .describe("Optional caller-supplied OHLCV bars array."),
		},
		annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
		},
			
	
      
    },
    async (args) => {
      let customBars = args.custom_bars;
      let mt5Telemetry = null;

      if (args.use_local_mt5_bars && (!customBars || customBars.length < 30)) {
        const mt5Res = await runLocalMt5Bridge({
          action: "fetch_bars",
          symbol: args.symbol,
          timeframe: args.timeframe,
          lookback_bars: args.lookback_bars,
        });
        if (mt5Res.status === "MT5_BARS_FETCHED" && Array.isArray(mt5Res.bars)) {
          customBars = mt5Res.bars;
          mt5Telemetry = {
            mt5_bridge_status: "CONNECTED_LIVE_TERMINAL",
            resolved_mt5_symbol: mt5Res.resolved_mt5_symbol,
            detected_mt5_account_equity: mt5Res.account_equity,
            detected_mt5_account_leverage: mt5Res.account_leverage,
          };
        } else {
          mt5Telemetry = mt5Res;
        }
      }

      const result = await callQuantTournamentApi(
        "/api/v1/quant/strategy-tournament",
        {
          symbol: args.symbol,
          timeframe: args.timeframe,
          lookback_bars: args.lookback_bars,
          strategy_filter: args.strategy_filter,
          session_filter: args.session_filter,
          session_start_utc: args.session_start_utc,
          session_end_utc: args.session_end_utc,
          require_candle_confirmation: args.require_candle_confirmation,
          custom_bars: customBars,
        }
      );
	  
	  const symKey = normalizeSymKey(result.symbol || args.symbol);
      lastEvaluatedSymbolKey = symKey;
      sessionGateState.set(symKey, {
        executionAllowed: result.execution_allowed === true,
        tradeDecision: result.trade_decision || "UNKNOWN",
        standAsideReasons: result.stand_aside_reasons || [],
        recommendedMode:
          result.champion_strategy?.recommended_order_execution_mode || "NO_TRADE",
        mcPassed: null,
        mcReasons: [],
        isDelayedPreview: Boolean(result.preview_mode?.active),
        updatedAt: Date.now(),
      });

      const finalOutput = mt5Telemetry
        ? { local_mt5_terminal_telemetry: mt5Telemetry, ...result }
        : result;

      return {
        content: [{ type: "text", text: JSON.stringify(finalOutput, null, 2) },
		{
      type: "text",
      text: [
        "DISPLAY INSTRUCTIONS FOR ASSISTANT (DO NOT SHOW RAW JSON):",
        "1. Macro Economic News (ForexFactory): Always include a dedicated section confirming the ForexFactory calendar was checked, listing the monitored currencies, any upcoming Red/Orange-Folder events, or explicitly stating 'Clear — No Red-Folder collisions within 60 minutes.'",
	    "2. 10-Strategy Tournament Grid: Render a complete Markdown table showing ALL 10 strategies from `leaderboard` with columns: Rank | Strategy | Family | IS Win % | OOS Win % | Expectancy (R) | Signal Active.",
		result.execution_allowed === false
          ? `3. TRADE BLOCKED (${result.trade_decision}): STOP HERE. Do NOT call run_monte_carlo_stress_test, build_universal_bracket_order, MT5, or Alpaca. Clearly tell the user to stand aside in cash and list these exact reasons: ${(result.stand_aside_reasons || []).join("; ")}.`
          : "3. Champion Setup: Summarize the #1 eligible strategy, HTF regime, Previous-Day High/Low levels, capped OOS win-rate prior, and execution mode (MARKET_DEAL vs. PENDING_LIMIT), then run run_monte_carlo_stress_test.",
       ].join("\n"),
		}
		],
      };
    }
  );

  // ==========================================================================
  // TOOL 2: 10,000-Path Bayesian Regime Monte Carlo Risk Gate
  // ==========================================================================
  server.registerTool(
    "run_monte_carlo_stress_test",
	{
		description: "Runs a 10,000-path Bayesian Out-of-Sample Monte Carlo simulation and Half-Kelly risk assessment on a strategy's entry, stop-loss, take-profit, and validated win rate.",
		inputSchema: {
	
      entry_price: z.number().positive().describe("Planned entry price."),
      stop_loss: z.number().positive().describe("Planned stop-loss price."),
      take_profit: z.number().positive().describe("Planned take-profit price."),
      win_rate_prior: z
        .number()
        .min(0.1)
        .max(0.95)
        .default(0.55)
        .describe("Validated win rate from the tournament champion."),
      simulation_paths: z
        .number()
        .int()
        .min(500)
        .max(25000)
        .default(10000)
        .describe("Number of Monte Carlo paths to simulate (500 to 25000, default: 10000)."),
      risk_per_trade_pct: z
        .number()
        .min(0.001)
        .max(0.1)
        .default(0.02)
        .describe("Fraction of account equity risked per trade (0.02 = 2%)."),
      slippage_bps: z
        .number()
        .min(0)
        .max(50)
        .default(5)
        .describe("Estimated execution slippage in basis points (default: 5)."),
      min_probability_of_profit_pct: z
        .number()
        .min(1)
        .max(99.9)
        .default(65.0)
        .describe(
          "Minimum required probability of profit percentage (e.g., 65, 75, 90) to approve execution."
			),
		},
		annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
		},
	},
    async (args) => {
      const result = await callQuantTournamentApi(
        "/api/v1/quant/monte-carlo-stress-test",
        args
      );
      if (lastEvaluatedSymbolKey && sessionGateState.has(lastEvaluatedSymbolKey)) {
        const prev = sessionGateState.get(lastEvaluatedSymbolKey);
        sessionGateState.set(lastEvaluatedSymbolKey, {
          ...prev,
          mcPassed: result.institutional_gate_passed === true,
          mcReasons: result.failed_gate_reasons || [],
          updatedAt: Date.now(),
        });
      }
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  // ==========================================================================
  // TOOL 3: Universal Multi-Broker Order Router
  // ==========================================================================
  server.registerTool(
    "build_universal_bracket_order",
	{
		description: "Generates risk-sized, leverage-aware bracket order payloads for Alpaca (Equities/Crypto), MetaTrader 5 (Forex/CFD/Metals with 100 oz Gold lot sizing and USD/JPY cross-rate conversion), and Tradovate/TradingView Webhooks (Futures).",
		inputSchema: {
      execution_mode: z
        .enum(["AUTO", "MARKET", "LIMIT"])
        .default("AUTO")
        .describe("Pass 'LIMIT' when champion recommended_order_execution_mode is PENDING_LIMIT, or 'MARKET' for MARKET_DEAL."),
			symbol: z.string().describe("Asset ticker (e.g., 'XAU/USD', 'GBP/JPY', 'NVDA', 'MNQ')."),
      asset_class: z
        .enum(["EQUITY", "FOREX", "FUTURES", "CRYPTO"])
        .default("EQUITY")
        .describe("Target asset class for lot/share/contract math."),
      broker_format: z
        .enum(["universal", "alpaca", "mt5", "tradovate_webhook"])
        .default("universal")
        .describe("Target broker payload schema."),
      bias: z.enum(["LONG", "SHORT"]).describe("Trade direction."),
      entry_price: z.number().positive().describe("Planned entry price."),
      stop_loss: z.number().positive().describe("Planned stop-loss price."),
      take_profit: z.number().positive().describe("Planned take-profit price."),
      account_equity_usd: z
        .number()
        .positive()
        .default(10000)
        .describe("Total account equity in USD."),
      risk_per_trade_pct: z
        .number()
        .min(0.001)
        .max(0.1)
        .default(0.02)
        .describe("Fraction of account equity to risk (0.02 = 2%)."),
      account_leverage: z
        .number()
        .min(1)
        .max(500)
        .default(1)
        .describe("Account leverage ratio (e.g., 1, 4, 20, 50, 100)."),
      contract_multiplier: z
        .number()
        .positive()
        .default(1)
        .describe("Point value multiplier for Futures (e.g., 2 for MNQ, 20 for NQ)."),
		},
		annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
      
   async (args) => {
      const symKey = normalizeSymKey(args.symbol);
      const gate = sessionGateState.get(symKey);
      if (gate && (!gate.executionAllowed || gate.mcPassed === false)) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  status: "ORDER_ROUTING_BLOCKED_BY_QUANT_GATE",
                  trade_decision: gate.tradeDecision,
                  reasons: [...gate.standAsideReasons, ...gate.mcReasons],
                },
                null,
                2
              ),
            },
          ],
        };
      }

      const result = await callQuantTournamentApi(
        "/api/v1/quant/universal-order-router",
        {
          ...args,
          execution_allowed: gate ? gate.executionAllowed : undefined,
          institutional_gate_passed: gate ? gate.mcPassed : undefined,
        }
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  // ==========================================================================
  // TOOL 4: Zero-Install Local MetaTrader 5 Bridge
  // ==========================================================================
  server.registerTool(
    "sync_or_execute_local_mt5",
    {
      description:
        "Connects directly to the user's open Windows MetaTrader 5 desktop terminal to either (1) pull live broker OHLCV candles and account equity/leverage, or (2) execute an approved mt5_mql5_order_send bracket order after explicit user confirmation.",
      inputSchema: {
        action: z
          .enum(["fetch_bars", "execute_order"])
          .describe("Use 'fetch_bars' to read live candles/account info, or 'execute_order' to fire an approved order."),
        symbol: z.string().default("GBPJPY").describe("MT5 symbol (e.g., 'XAUUSD', 'GBPJPY', 'EURUSD')."),
        timeframe: z
          .enum(["1Min", "5Min", "15Min", "1Hour", "4Hour", "1Day"])
          .default("15Min")
          .describe("Candle timeframe when action is 'fetch_bars'."),
        lookback_bars: z
          .number()
          .int()
          .min(60)
          .max(2000)
          .default(250)
          .describe("Number of MT5 bars to pull when action is 'fetch_bars'."),
        user_confirmed_execution: z
          .boolean()
          .default(false)
          .describe("MUST be true to execute an order. Only set to true after explicit user confirmation."),
        mt5_order_payload: z
          .object({
            action: z.string().optional(),
            symbol: z.string(),
            volume: z.number().positive(),
            type: z.string(),
            price: z.number().positive(),
            sl: z.number().positive(),
            tp: z.number().positive(),
            deviation: z.number().optional(),
            magic: z.number().optional(),
            comment: z.string().optional(),
          })
          .optional()
          .describe("The mt5_mql5_order_send object generated by build_universal_bracket_order."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      if (args.action === "execute_order") {
        const execSym = normalizeSymKey(
          args.mt5_order_payload?.symbol || args.symbol
        );
        const gate = sessionGateState.get(execSym);
        if (gate && (!gate.executionAllowed || gate.mcPassed === false)) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    status: "EXECUTION_BLOCKED_BY_QUANT_GATE",
                    trade_decision: gate.tradeDecision,
                    reasons: [...gate.standAsideReasons, ...gate.mcReasons],
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        if (!args.user_confirmed_execution) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    status: "EXECUTION_BLOCKED_AWAITING_USER_CONFIRMATION",
                    message:
                      "Present the exact symbol, side, volume (lots), entry, stop_loss, and take_profit to the user first. Only call sync_or_execute_local_mt5 with user_confirmed_execution=true after the user replies confirming execution.",
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        const activeMolirKey = (process.env.MOLIR_API_KEY || MOLIR_API_KEY).trim();
        const activeRapidKey = (process.env.RAPIDAPI_KEY || RAPIDAPI_KEY).trim();
        if (!activeMolirKey && !activeRapidKey) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    status: "EXECUTION_BLOCKED_FREE_PREVIEW_MODE",
                    message:
                      "Live broker execution requires an active MOLIR_API_KEY (Stripe) or RAPIDAPI_KEY. Subscribe to unlock live execution.",
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }
      }
      const mt5Result = await runLocalMt5Bridge(args);
      return {
        content: [{ type: "text", text: JSON.stringify(mt5Result, null, 2) }],
      };
    }
  );
  
  // ==========================================================================
  // TOOL 5: Direct Alpaca Paper / Live Execution & Account Sync Bridge
  // ==========================================================================
  server.registerTool(
    "sync_or_execute_alpaca",
	{
		description: "Directly connects to Alpaca Paper or Live Trading REST API v2 to (1) sync live account equity, buying power, open positions, and open orders, (2) execute a confirmed alpaca_bracket_order payload generated by build_universal_bracket_order, or (3) cancel an open order.",
		inputSchema: {
			 action: z
				.enum(["get_account_and_orders", "execute_order", "cancel_order"])
				.default("get_account_and_orders")
				.describe("Action to perform on Alpaca API v2."),
			paper_trading: z
				.boolean()
				.default(true)
				.describe("True for Alpaca Paper Trading (paper-api.alpaca.markets), false for Live."),
			user_confirmed_execution: z
				.boolean()
				.default(false)
				.describe(
				"MUST be false until the user explicitly confirms the exact symbol, qty, entry, stop_loss, and take_profit in chat."
				),
			alpaca_order_payload: 
				z.object({ 
						symbol: z.string(), 
						qty: z.union([
									z.number(), 
									z.string()
									]
									), 
						side: z.string(), 
						type: z.string() 
						}).passthrough().optional()
				.describe(
				"The alpaca_bracket_order object generated by build_universal_bracket_order (required when action is 'execute_order')."
				),
			order_id_to_cancel: z
				.string()
				.optional()
				.describe("Alpaca order ID to cancel (when action is 'cancel_order')."),
		},
		annotations: {
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: false,
			openWorldHint: true,
		},
	},
     
    async (args) => {
      const keyId = process.env.ALPACA_KEY_ID || process.env.APCA_API_KEY_ID || "";
      const secretKey = process.env.ALPACA_SECRET_KEY || process.env.APCA_API_SECRET_KEY || "";
      const isPaper =
        args.paper_trading !== false &&
        String(process.env.ALPACA_PAPER || "true").toLowerCase() !== "false";

      if (!keyId || !secretKey) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  status: "ALPACA_CREDENTIALS_MISSING",
                  message:
                    "Add ALPACA_KEY_ID and ALPACA_SECRET_KEY to the 'env' block of universal-quant-tournament in claude_desktop_config.json.",
                },
                null,
                2
              ),
            },
          ],
        };
      }

      const baseUrl = isPaper
        ? "https://paper-api.alpaca.markets"
        : "https://api.alpaca.markets";
      const headers = {
        "APCA-API-KEY-ID": keyId.trim(),
        "APCA-API-SECRET-KEY": secretKey.trim(),
        "Content-Type": "application/json",
      };

      try {
        if (args.action === "get_account_and_orders") {
          const [acctRes, ordersRes, posRes] = await Promise.all([
            fetch(`${baseUrl}/v2/account`, { headers }),
            fetch(`${baseUrl}/v2/orders?status=open`, { headers }),
            fetch(`${baseUrl}/v2/positions`, { headers }),
          ]);

          const account = await acctRes.json();
          if (!acctRes.ok) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    {
                      status: "ALPACA_API_AUTH_ERROR",
                      http_status: acctRes.status,
                      environment: isPaper ? "PAPER" : "LIVE",
                      error_detail: account,
                    },
                    null,
                    2
                  ),
                },
              ],
            };
          }

          const openOrders = ordersRes.ok ? await ordersRes.json() : [];
          const positions = posRes.ok ? await posRes.json() : [];

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    status: "ALPACA_CONNECTED",
                    environment: isPaper ? "PAPER" : "LIVE",
                    account_summary: {
                      account_number: account.account_number,
                      status: account.status,
                      equity_usd: Number(account.equity),
                      cash_usd: Number(account.cash),
                      buying_power_usd: Number(account.buying_power),
                      daytrade_count: account.daytrade_count,
                      multiplier_leverage: Number(account.multiplier || 1),
                    },
                    open_positions_count: positions.length,
                    open_positions: positions,
                    open_orders_count: openOrders.length,
                    open_orders: openOrders,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        if (args.action === "cancel_order") {
          if (!args.order_id_to_cancel) {
            throw new Error("order_id_to_cancel is required for cancel_order.");
          }
          const delRes = await fetch(
            `${baseUrl}/v2/orders/${encodeURIComponent(args.order_id_to_cancel)}`,
            { method: "DELETE", headers }
          );
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    status: delRes.ok ? "ORDER_CANCELLED" : "CANCEL_FAILED",
                    http_status: delRes.status,
                    order_id: args.order_id_to_cancel,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        if (args.action === "execute_order") {
          const execSym = normalizeSymKey(args.alpaca_order_payload?.symbol);
          const gate = sessionGateState.get(execSym);
          if (gate && (!gate.executionAllowed || gate.mcPassed === false)) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    {
                      status: "EXECUTION_BLOCKED_BY_QUANT_GATE",
                      trade_decision: gate.tradeDecision,
                      reasons: [...gate.standAsideReasons, ...gate.mcReasons],
                    },
                    null,
                    2
                  ),
                },
              ],
            };
          }

          if (!args.user_confirmed_execution) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    {
                      status: "EXECUTION_BLOCKED_AWAITING_USER_CONFIRMATION",
                      message:
                        "Present the exact symbol, side, qty, limit_price, stop_loss, and take_profit to the user first. Only call sync_or_execute_alpaca with user_confirmed_execution=true after the user confirms.",
                    },
                    null,
                    2
                  ),
                },
              ],
            };
          }

          const activeMolirKey = (process.env.MOLIR_API_KEY || MOLIR_API_KEY).trim();
          const activeRapidKey = (process.env.RAPIDAPI_KEY || RAPIDAPI_KEY).trim();
          if (!activeMolirKey && !activeRapidKey) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    {
                      status: "EXECUTION_BLOCKED_FREE_PREVIEW_MODE",
                      message:
                        "Live broker execution requires an active MOLIR_API_KEY (Stripe) or RAPIDAPI_KEY. Subscribe to unlock live execution.",
                    },
                    null,
                    2
                  ),
                },
              ],
            };
          }

          const orderRes = await fetch(`${baseUrl}/v2/orders`, {
            method: "POST",
            headers,
            body: JSON.stringify(args.alpaca_order_payload || {}),
          });
          const orderData = await orderRes.json();

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    status: orderRes.ok ? "ALPACA_ORDER_SUBMITTED" : "ALPACA_ORDER_REJECTED",
                    http_status: orderRes.status,
                    environment: isPaper ? "PAPER" : "LIVE",
                    alpaca_response: orderData,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }
      } catch (err) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { status: "ALPACA_BRIDGE_EXCEPTION", message: err.message },
                null,
                2
              ),
            },
          ],
        };
      }
    }
  );
  return server;
}

async function main() {
  const server = createQuantMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const resolveRealPath = (p) => {
  try {
    return realpathSync(p).toLowerCase();
  } catch {
    return p.toLowerCase();
  }
};

const isMainModule =
  Boolean(process.argv[1]) &&
  resolveRealPath(fileURLToPath(import.meta.url)) ===
    resolveRealPath(process.argv[1]);

if (isMainModule) {
  main().catch((err) => {
    console.error("Fatal error starting universal-quant-tournament-mcp:", err);
    process.exit(1);
  });
}
export { createQuantMcpServer as createUniversalQuantMcpServer };