# MC-BOT: 자율 생존 봇 (1단계)

LLM 없이 **결정적 상태머신(FSM) + 우선순위 인터럽트**만으로 마인크래프트 야생에 접속해
맨몸 → 나무 → 돌 → 식량 → 철 풀셋·방패 → 야간 생존까지 스스로 진행하는 봇입니다.

## 빠른 시작

필요한 것: **Node.js 22 이상** (최신 mineflayer의 요구 버전), 오프라인 모드 마인크래프트 자바 서버

```bash
cp .env.example .env
```

`.env`에서 서버 주소와 `OWNER_NAME`(내 닉네임)을 고친 뒤:

```bash
npm install && npm start
```

서버와의 연결이 끊기면 자동으로 재접속합니다. `Ctrl+C`로 종료합니다.

| 항목 | 설명 |
|---|---|
| `MC_HOST`, `MC_PORT` | 서버 주소 |
| `MC_USERNAME` | 봇 닉네임 (오프라인 모드, 영문/숫자/_ 3~16자) |
| `MC_VERSION` | 서버 버전. 비우면 자동 감지 |
| `OWNER_NAME` | 채팅 명령을 쓸 닉네임. 쉼표로 여러 명 |
| `MINE_HIDDEN_ORES` | `true`면 벽 속 광석도 찾음(사실상 엑스레이). 기본 `false` |
| `LOG_DIR` | 로그 폴더 (기본 `logs`) |

## 로컬 서버로 테스트하기

### 바닐라

1. [공식 다운로드 페이지](https://www.minecraft.net/download/server)에서 `server.jar`를 받아 빈 폴더에 둡니다. 1.21.x는 Java 21이 필요합니다.
2. 한 번 실행하면 `eula.txt`가 생깁니다. [EULA](https://aka.ms/MinecraftEULA)를 읽고 동의하면 `eula=true`로 바꿉니다.
3. `server.properties`를 고칩니다.
   ```properties
   online-mode=false
   spawn-protection=0
   difficulty=normal
   ```
   `spawn-protection`이 0이 아니고 OP가 한 명이라도 있으면 봇이 스폰 근처 블록을 캘 수 없습니다.
4. 서버를 켜고 봇을 실행합니다.
   ```bash
   java -Xmx2G -jar server.jar nogui
   ```

`online-mode=false` 서버는 누구나 아무 닉네임으로 접속할 수 있습니다. 채팅 명령 권한도 닉네임으로만 확인하므로
**인터넷에 공개하지 말고 로컬/사설망에서만** 쓰세요.

### Paper

[papermc.io](https://papermc.io/downloads/paper)에서 받아 위와 똑같이 설정합니다.
Paper의 anti-xray를 켜면 벽 속 광석 정보가 가짜로 오므로 `MINE_HIDDEN_ORES=false`를 유지하세요.

### 지원 버전

`MC_VERSION`을 비워 두면 서버 버전을 자동으로 맞춥니다. **1.21.4를 권장**합니다.

| 서버 | 확인한 범위 |
|---|---|
| 바닐라 1.21.4 | 개발·시험 기준 버전 |
| 바닐라 1.21.11, 1.20.4 | 접속부터 철 채굴까지 동작 확인 |
| Paper 1.21.4 | 접속과 초반 단계 동작 확인 |

그 밖의 버전은 [mineflayer가 지원하는 범위](https://github.com/PrismarineJS/mineflayer#features)면 접속은 되지만 시험하지 않았습니다.
철 단계는 1.18 이후 지형(철이 많은 Y 16)에 맞춰져 있습니다.

## 채팅 명령 (`OWNER_NAME` 전용)

| 명령 | 동작 |
|---|---|
| `!status` | 단계, 현재 작업, HP/허기, 좌표, 목표 아이템 현황 |
| `!pause` / `!resume` | 목표 진행 일시정지/재개. 일시정지 중에도 전투·식사 등 생존 행동은 합니다 |
| `!come` | 부른 사람이 있던 위치로 이동 (봇에게 보이는 거리 안에 있어야 함). 도중에 위험을 만나면 처리한 뒤 이어서 갑니다 |
| `!stop` | 안전 종료 |

## 동작 방식

**진행도를 저장하지 않습니다.** 매번 인벤토리를 새로 스캔해 "아직 안 끝난 첫 단계"를 고르므로
죽거나 도구가 깨지면 별도 처리 없이 부족한 단계로 돌아갑니다.

| 단계 | 완료 조건 |
|---|---|
| `GET_WOOD` | 남은 제작에 필요한 나무 확보 (처음엔 원목 14개 채집) |
| `STONE_TOOLS` | 돌 곡괭이·검·도끼 + 화로 + 작업대 |
| `GET_FOOD` | 구운 고기 6개 이상 (연료: 석탄 → 목탄 → 판자) |
| `GET_IRON` | 석탄 8개, 철 **30개** (갑옷 24 + 곡괭이 3 + 검 2 + 방패 1) |
| `SMELT_AND_GEAR` | 철 갑옷 4부위·방패 착용, 철 검·곡괭이 보유. 30개를 다 모을 때까지 기다리지 않고 철 9개마다 구워 방패 → 흉갑 → 검 순으로 먼저 만듭니다 |
| `SURVIVE_NIGHT` | 철 장비를 갖춘 상태로 밤을 한 번 무사히 넘김 → 1단계 클리어 |

인터럽트는 100ms마다 검사하고 우선순위가 높으면 하던 일을 즉시 중단시킵니다.

| 우선순위 | 인터럽트 | 조건 → 행동 |
|---|---|---|
| 100 | 용암/화상 | 닿음·인접 → 블록으로 막고 안전한 칸으로 |
| 95 | 익사 | 산소 부족 → 떠올라 뭍으로 |
| 90 | 매몰 | 모래·자갈에 묻힘 → 파냄 |
| 80 | 적 | 시야 안 적대 몹 → 전투, 크리퍼는 치고 빠지기, 체력 8 이하면 밀폐·도주 |
| 70 | 체력 회복 | 체력 8 이하 → 몸을 막고 먹으며 회복 |
| 60 | 식사 | 허기 14 이하(다쳤으면 18 미만) + 음식 보유 |
| 40 | 야간 | 양털 3개 이상이면 침대로 밤 스킵, 아니면 벙커. 채굴 단계면 땅속에서 계속 작업 |
| 30 | 끼임 | 10초간 이동·진척 없음 → 경로 재계산 → 주변 블록 파기 → 랜덤 이동 |

낙하는 발동 후 대처가 아니라 **예방**합니다. 길찾기는 3칸 넘게 뛰어내리지 않고, 굴착은 바닥이 비면 블록을 놓고 건넙니다.

"노출 광석"은 공기와 맞닿은 광석을 뜻하며, 서버가 보내 준 청크 데이터에서 찾기 때문에 아직 눈으로 보지 못한 동굴 속 광석도 포함됩니다.

## 로그

`logs/run-YYYYMMDD-HHMM.jsonl`에 한 줄에 한 이벤트씩 남습니다. `t`는 첫 접속 이후 밀리초입니다.

```json
{"ts":"2026-01-01T00:12:34.000Z","t":754000,"type":"milestone","key":"fullIronMs","elapsedMs":754000,"previousBestMs":901000,"isBest":true}
```

- 주요 `type`: `stage`, `interrupt`, `craft`, `smelt`, `mine`, `kill`, `damage`, `death`(원인·잃은 아이템), `night`, `stuck`, `milestone`, `status`(30초마다)
- 철 풀셋 달성 시간(`fullIronMs`)과 1단계 클리어 시간(`stage1ClearMs`)은 `logs/records.json`의 최고 기록과 자동 비교합니다. 인벤토리가 빈 상태로 시작한 실행만 비교합니다.
- `DEBUG_BOT=1 npm start`로 실행하면 내부 스킬 실패 사유까지 콘솔에 나옵니다.

## 코드 구조

```
src/
  index.ts          실행·재접속·종료
  bot.ts            접속 1회분 조립
  core/planner.ts   단계 판정 (순수 함수, 테스트 대상)
  core/engine.ts    단일 실행 루프 + 인터럽트 선점
  core/goalRunner.ts 다음 단계 선택·실패 시 장소 이동
  core/context.ts   공용 컨텍스트, 중단 가능한 guard/sleep
  goals/            단계별 실행 함수
  interrupts/       생존 인터럽트, 끼임 탈출
  skills/           이동·굴착·채집·제작·제련·전투·은신·식사
  ops/              로그·통계·채팅 명령
```

식사와 갑옷 장착은 플러그인 대신 직접 구현했습니다. 플러그인은 자체 타이머로 손에 든 아이템을 바꿔
채굴·전투와 충돌하는데, 여기서는 모든 행동이 하나의 루프를 거쳐야 하기 때문입니다.

```bash
npm test
```

```bash
npm run typecheck
```

## 2·3단계 확장 포인트

새 단계를 추가하는 순서:

1. `core/planner.ts`: `Stage`와 `STAGES`에 이름을 넣고 `isStageDone`에 완료 조건을 씁니다.
2. `goals/`에 실행 함수를 만들고 `goals/index.ts`의 `GOALS`에 등록합니다. 도중에 언제든 중단·재실행될 수 있게 작성합니다.
3. 지하에서 밤새 할 수 있는 일이면 `worksUnderground`에도 추가합니다.

| 확장 | 손댈 곳 |
|---|---|
| 다이아 (2단계) | `skills/gather.ts`의 `huntOre`에 광석 이름과 목표 높이(Y −59)를 인자로 넘기고, 용암이 많은 깊이이므로 물양동이 스킬 추가 |
| 농장·건축 (2단계) | `skills/blocks.ts`의 `placeAt`으로 설계도를 순서대로 설치. 거점 좌표는 `Memory`에 저장 |
| 네더·엔더드래곤 (3단계) | `interrupts/`에 화염·가스트 대응 추가, `world.ts`의 밤/하늘 판정을 차원별로 분기 |
| 스피드런 모드 | `ops/logger.ts`의 `Records`에 구간 키를 추가하고 `log.record()` 호출 |
