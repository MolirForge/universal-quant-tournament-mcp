import os
import time
import requests

# Set these via env vars or paste directly from your index.js
RAPIDAPI_KEY = os.getenv("RAPIDAPI_KEY", "f7c04591d9mshd5191ffa5d43ca2p119153jsn2d1524b2257e").strip()
RAPIDAPI_HOST = os.getenv("RAPIDAPI_HOST", "universal-quant-strategy-tournament.p.rapidapi.com").strip()
ENDPOINT_PATH = "/api/v1/quant/strategy-tournament"  # Match the path in index.js

TIMEFRAME = "5m"
WATCHLIST = [
    "EUR/USD", "GBP/USD", "USD/JPY", "GBP/JPY", "AUD/USD",
    "USD/CAD", "XAU/USD", "BTC/USD", "ETH/USD"
]

def scan():
    if not RAPIDAPI_KEY:
        raise ValueError("Set RAPIDAPI_KEY in your environment first.")

    url = f"https://{RAPIDAPI_HOST}{ENDPOINT_PATH}"
    headers = {
        "X-RapidAPI-Key": RAPIDAPI_KEY,
        "X-RapidAPI-Host": RAPIDAPI_HOST,
        "Content-Type": "application/json",
    }

    print(f"Scanning {len(WATCHLIST)} tickers on {TIMEFRAME}...\n")
    green_signals = []

    for symbol in WATCHLIST:
        try:
            resp = requests.post(
                url,
                headers=headers,
                json={"symbol": symbol, "timeframe": TIMEFRAME},
                timeout=25,
            )
            if resp.status_code != 200:
                print(f"[ERR  ] {symbol:<8} | HTTP {resp.status_code}")
                continue

            data = resp.json()
            champ = data.get("champion_strategy") or {}
            macro = (data.get("forex_factory_macro_calendar") or {}).get("high_impact_collision_within_60m", False)

            if macro:
                print(f"[NEWS ] {symbol:<8} | Blocked by ForexFactory red-folder window")
                continue

            is_live = champ.get("signal_active", False)
            mode = champ.get("recommended_order_execution_mode", "NONE")
            bias = champ.get("bias", "?")
            entry = champ.get("entry_price", "?")
            trigger = champ.get("entry_candle_trigger", "NONE")
            edge = champ.get("edge_above_breakeven_pct", 0)

            if is_live:
                green_signals.append(symbol)
                print(f"[LIVE ] {symbol:<8} | {bias:<5} | Market Entry @ {entry} | Trigger: {trigger} | Edge: +{edge}%")
            elif mode == "PENDING_LIMIT":
                print(f"[LIMIT] {symbol:<8} | {bias:<5} | Limit Entry  @ {entry} | Waiting on candle ({trigger}) | Edge: +{edge}%")
            else:
                print(f"[SKIP ] {symbol:<8} | Mode: {mode} | Trigger: {trigger}")

        except Exception as e:
            print(f"[FAIL ] {symbol:<8} | {e}")

        time.sleep(0.5)

    print("\n--- Ready to Record ---")
    print(", ".join(green_signals) if green_signals else "None right now (check if macro news filter is active).")

if __name__ == "__main__":
    scan()