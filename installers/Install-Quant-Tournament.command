#!/bin/bash
echo "======================================================"
echo "  Universal Quant Tournament MCP - One-Click Setup"
echo "======================================================"
echo ""

if ! command -v npx >/dev/null 2>&1; then
  echo "Node.js is not installed on this Mac."
  if command -v brew >/dev/null 2>&1; then
    echo "Installing Node.js via Homebrew..."
    brew install node
  else
    echo "Opening nodejs.org in your browser..."
    open "https://nodejs.org/"
    echo "Please install the LTS version, then run this installer again."
    read -p "Press Enter to close..."
    exit 1
  fi
fi

echo "Starting the setup wizard..."
echo ""
npx -y universal-quant-tournament-mcp@latest init

echo ""
echo "======================================================"
echo "  Setup complete! You can close this window now."
echo "======================================================"
read -p "Press Enter to close..."