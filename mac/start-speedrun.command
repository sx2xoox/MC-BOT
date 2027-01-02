#!/bin/bash
# 봇을 스피드런 경로로 실행: 최소 장비만 챙겨 네더까지 최단으로 (서버를 먼저 켜 두세요)
export ROUTE=speedrun
exec bash "$(dirname "$0")/start-bot.command"
