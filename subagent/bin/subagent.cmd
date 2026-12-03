@echo off
deno run --no-config --no-lock --allow-read --allow-write --allow-env --allow-run --allow-sys=homedir "%~dp0..\subagent.ts" %*
