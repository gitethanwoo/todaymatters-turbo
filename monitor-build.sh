#!/bin/bash
# EAS Build Monitor
# Checks build status every 30 seconds

cd /Users/colezerman/Projects/todaymatters-turbo

echo "🔍 EAS Build Monitor Started - $(date)"
echo "Checking every 30 seconds..."
echo "Press Ctrl+C to stop"
echo ""

while true; do
    echo "--- Check at $(date +%H:%M:%S) ---"
    
    # Check if build process is still running
    if ps -p 20365 > /dev/null 2>&1; then
        echo "✅ Build process still running (PID 20365)"
    else
        echo "❌ Build process has stopped!"
        echo "Fetching final status..."
        npx eas-cli build:list --platform android --limit 1 --non-interactive
        break
    fi
    
    # Try to get latest build status
    npx eas-cli build:list --platform android --limit 1 --non-interactive 2>&1 | grep -A 5 "Builds for"
    
    echo ""
    sleep 30
done
