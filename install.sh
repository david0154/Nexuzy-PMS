#!/usr/bin/env bash
# Nexuzy PMS - Automated Installation for Linux & macOS
# Developed by Nexuzy Lab

set -e

echo "========================================================"
echo "  Nexuzy PMS - Automated Installation (Linux / macOS)"
echo "  Developed by Nexuzy Lab"
echo "========================================================"
echo ""

if ! command -v node >/dev/null 2>&1; then
    echo "[ERROR] Node.js is not installed."
    echo "Please install Node.js 20 LTS (18.17 or newer is required):"
    echo "  Ubuntu/Debian: curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs"
    echo "  macOS (Homebrew): brew install node"
    exit 1
fi

# The package requires Node 18.17+, and distribution packages (for example the
# Ubuntu 22.04 apt build) ship an older version.
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$NODE_MAJOR" -lt 18 ]; then
    echo "[ERROR] Node.js 18.17 or newer is required. Found: $(node -v)"
    echo "Install Node.js 20 LTS from https://nodejs.org or with NodeSource, then run this script again."
    exit 1
fi

echo "[1/4] Node.js version detected: $(node -v)"
echo "[2/4] Installing application dependencies..."
npm install --no-audit

echo "[3/4] Preparing data and backup storage..."
mkdir -p data backups
chmod +x start.sh 2>/dev/null || true

echo "[4/4] Creating a desktop shortcut..."
node scripts/create-shortcut.js || echo "[WARN] Shortcut could not be created. Run 'npm run shortcut' later; the PMS still starts with ./start.sh."

echo ""
echo "========================================================"
echo "  Installation Completed Successfully!"
echo "  Run './start.sh' to launch Nexuzy PMS."
echo "========================================================"
