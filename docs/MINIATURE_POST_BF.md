# BF 착지 이후 소스 계약

`postBFRecord*`는 실제 로컬 제작 자료와 공정 원본을 SHA-256으로 확인한 뒤 제품별 post-BF 기록을 만든다. `loadPostBFRecord(topology, productId)`는 앱의 기존 Vite raw 로더와 `transferTextSha`를 사용한다. 시험용 경로는 같은 검증을 거치는 `readPostBFRecord`다. 원본·제품·분기·입출력·배치가 어긋나면 `TransferSourceError`로 거부하며, 확인된 비적용 제품만 `null`을 반환한다.

## 적용 범위와 원본

탄소강 13개 제품 slab, bloom, billet, hr, plate, wire, cr, gi, ga, hgi, eg, go, ngo의 **process** 분기에서만 적용한다. 스테인리스와 티타늄 7개 경로에는 적용하지 않는다. raw-sea 등의 원료 분기에 공정 변환을 붙이지 않는다.

- `backend/app/data/factory_stock_policy_v1.json`과 `operations_routes.json`: 제조 단계 BF-A / cs-bf의 ORE → HOT_METAL, 다음 BOF-A / cs-bof의 HOT_METAL 입력.
- `assets/source/steelmaking/{recipe.json,mechanics.json,upstream.py}`와 실제 public manifest: BF·BOF의 모델, 원본 접촉 소켓, 가동 부품.
- `shared/factory-layout.json`과 `backend/app/operations/{transport,travel}.py`: 기존 ERP 좌표계의 철도 운반 선언 및 논리 보관 주체.
- `shared/miniature-post-bf-operations.json`: 독립 도메인 검증자의 실제 격리 SQL 원장에서 제품별 물질 버전·전송·이벤트를 투영한 57KB 영수증. 실행 DB에 쓰는 기능은 없다.

이 파일들의 고정 해시는 `postBFRecordSources.ts`에 있다. BF-A LOD0은 `ac75de1bc3e14a91620f3fb5cc7c9f0149dd5e27845d7c21b47e59d7569a29a9`, BOF-A LOD0은 `6204f021e89b8d7c7d45f33a439d49f5d2dbbeb5a907d31feea1ac5e4b57ad08`이다. 모델은 현재 미니어처 배치 [115,0,10]m / [178,0,10]m, 회전 0, 축척 1로 바인딩한다. 소켓 노드와 로컬 접촉 오프셋을 그대로 제공하고, 물리 위치의 독립 실측은 별도 기하 검증에 맡긴다.

## 서로 다른 승인과 시간

`conversion`은 ERP 공정 선언이며 시료가 실제 녹았다는 증거가 아니다. ERP 시간 6000ms는 6초다. 별도 `production.py`의 BF-01 / BOF-01 틱 투영을 BF-A에 연결하지 않으므로 `simulation_duration_ticks`는 `null`이다. 원장의 `at_ms`, 업무 시각, 네이티브 클립의 초, 화면 관찰 단계 시간은 서로 다른 기준이다.

| 기록 | 확인된 시간/상태 | 의미 |
| --- | --- | --- |
| BF 공정 | 6000ms | 합성 ERP 제조 시간 |
| BF-A.tap_control | 원본 GLB 0..3초, 0..1.1rad | 드릴 hub/arm의 기구 동작 |
| WAITING | 시간 `null` | 자원 경합에 따라 변동 |
| LOADING | 1000ms | CRANE-BF-A의 논리 보관 |
| IN_TRANSIT | 3000ms | TORPEDO-A의 논리 보관 |
| UNLOADING | 1000ms | CRANE-BOF-A의 논리 보관 |
| ARRIVED | 시간 `null` | OPS-BOF-A-ENTRY 도착, 추가 단계 시간 없음 |

구형 레이아웃의 `PATH-BF-A--BOF-A`는 mode `hot_metal_car`, network `rail`, 차량 `TORPEDO-A`, 출발/도착 크레인 `CRANE-BF-A` / `CRANE-BOF-A`를 지정한다. 그 좌표계의 길이 약 18.8은 `schematic_path_length`이며 미니어처 이동 거리가 아니다. `travel.py`의 최소 3000ms 규칙을 그대로 적용한다. 보관 단계는 WAITING → LOADING → IN_TRANSIT → UNLOADING → ARRIVED이며, 원본의 완료 상태는 DELIVERED가 아니다.

현재 미니어처의 대응 13개 연결은 mode `hot_metal`, profile `torpedo`, `missing_port` 3개, 이동 간선·하위 경로 0개다. 따라서 논리 선언은 `source_declared`, 물리 반입은 `PENDING`, `path_admitted:false`, `physical_travel_m:0`이다. 기존 ERP 경로의 좌표를 옮겨 새 여행선을 만들지 않는다.

## 실제 격리 원장과 화면 시연

`custody`는 원본 기반 화면 시연이다. `live_execution:false`, 신규 물질 버전과 전송 ID는 `null`이다. 별도 `replay`는 `authority:isolated_scheduler_fixture`와 실제 격리 실행 ID, 원장 이벤트 ID, 물질 버전, 전송 ID를 제공한다. 사용자 실행 서버에서 전송을 실행했다는 뜻은 아니다.

영수증 원본은 관리 실행 `079337ea-0e74-40b1-a409-7dd70c1542a4/evidence/postbf-isolated-operations.json`, SHA-256 `a9cca8e90ea9523728b625a61628e24688b6db522bc85959fe143cdc517247bc`이다. 독립 검증자는 새 SQLite에서 수정하지 않은 fixture와 실제 service 콜백을 실행하고, 재조회한 1153개 이벤트와 외래 키·무결성을 확인했다. 이 데이터 작업자는 DB·서버를 변경하지 않고 영수증 바이트와 투영을 읽었다.

영수증에는 13개 제품의 15개 물질 단위가 있다(GA 3개). 예를 들어 MAT-slab-01은 V02 ORE → V03 HOT_METAL → V04 LIQUID_STEEL로 이어진다. BF 완료 92000ms, 크레인 적재 시작 115000ms, BOF 입력 도착 120000ms, BOF 시작 123000ms다. 이 사례의 23000ms 출발 대기와 3000ms BOF 대기를 모든 제품에 일반화하지 않는다. BOF로 가는 전송은 수신 공정 cs-bof에 묶인다.

## 물리 표현의 한계

원본 BF는 물질 객체·용융면·유량을 소유하지 않는다. `tap_control`은 고로벽을 뚫거나 `tap_race`를 움직이지 않는다. 실제 GLB 클립은 1.5초에 약 0.55rad, 3초에 1.1rad이며, LoopOnce/clamp로 관찰한다. 원본 recipe의 HOT_METAL과 mechanics 소켓의 LIQUID_IRON 명칭을 각각 보존한다. 소켓 존재만으로 물리 반입을 승인하지 않는다.

착지한 20mm 시료의 질량은 `null`, 물리 형상 변환은 `false`다. 합성 계획의 추적 금속량 20000kg, 원본 소켓 정격, 시료 질량을 동일시하지 않는다. 현재 작업트리 public 자산에 토피도 GLB가 없으므로, 과거 보관본을 활성 TORPEDO-A에 배치한 것처럼 반환하지 않는다. 물리 출선·차량 충전·BOF 인수는 이 계약으로 입증되지 않는다.

## 검증

자체 rollout `01a1d7cd-c58f-76a2-bcdf-94a7ff8d4e8d`의 실제 `turn_context`에서 `model:gpt-6.1-sol`, `effort:high`를 확인했다. 프로젝트 AGENTS와 저장소 보관 규칙을 읽었다. UI·독립 기하·화면 녹화 파일은 다른 담당자의 소유다.

관리 `npm test -- src/operations/routeInspection/postBFRecord.test.ts`와 `npm run typecheck`를 실행하며, 출력은 `.artifacts/runs/`에 둔다. 시험은 실제 앱 raw 로더, 모든 적용/비적용 제품, 누락·변조 원본, 잘못된 제품/분기/폼/포트/경로/배치 거부, 실제 BF·BOF GLB 해시와 네이티브 드릴 동작, 격리 원장 투영을 확인한다. 브라우저·Blender 검증과 실제 서버 실행은 이 작업의 범위가 아니다.

2026-11-14 최종 데이터 검증:

- 자체 32개와 기존 `oreHandoffRecord` / `routeSourceDetails`를 합친 **51개 통과**: 관리 실행 `0617b948-e8c5-40e6-8f94-8f2019c9bf8b`.
- 전체 `npm run typecheck` **통과**: 관리 실행 `e79a4d60-4ed9-4c45-944a-15c4d9a2de2a`.
- 15개 물질 단위의 165개 이벤트와 대기 시간을 원본 격리 영수증과 대조 **통과**: 관리 실행 `826b5a0c-3aef-4e5a-bbd7-15fa4674388d`.
- 해시 비교를 일시 제거하자 변조 원본 10개 케이스가 모두 실제로 실패함을 확인하고 바이트 복원. 관리 실행 `22cdb85f-15e8-496b-8b08-5a53c3105e9a`의 의도적 실패는 보존했다. 위 51개 검증은 복원 후 실행했다.
- 스킬 `check-test-junk` 검사 **통과**(`a2508fbb-d87e-4e27-8739-11356c90c2f0`). `check-no-excuse-rules` 도구는 저장소 TypeScript 5.9에서 제공하지 않는 TypeScript 7 `unstable/async`·`unstable/ast` API를 요구해 실행 불가였다(`100a79e0-df40-4320-a923-b548e348f58d`). 의존성을 바꾸지 않았으며, 전체 타입 검사와 담당 코드 검토로 확인했다. LSP는 기존 설치 거절 상태이므로 사용하지 않았다.

실제 실행 로그와 최종 데이터 freeze 목록은 위 0617b948 실행의 `evidence/`와 `/tmp/t7-postbf-data.md`에 남긴다. UI·기하·브라우저 담당자의 별도 결과를 이 데이터 검증으로 대체하지 않는다.

## 독립 검사 후 출처 계약 보완

초기 freeze의 출처 검사는 필수 항목의 존재만 확인하여, 다른 제품의 출처 추가·제품 scope 바꾸기·다른 gap 소유자·중복 gap·pending 검사 누락을 허용했다. 독립 결과 `/tmp/t7-postbf-frozen-initial.json`의 다섯 실패를 근거로 초기 READY를 철회했다.

수정된 선택 제품 p의 outgoing 출처 집합은 정확히 `connection:p:003`, `PATH-BF-A--BOF-A`, `scope:product:p`, `scope:internal:move` 네 개다. BF·BOF 단계의 출처는 각각 `step:p:cs-bf`/`cs-bf`, `step:p:cs-bof`/`cs-bof`이며, process 분기의 출처는 해당 `ROUTE-p` 하나다. 중복·추가·누락과 다른 제품·임의 참조를 거부한다.

gap의 기계 판독 계약은 code `missing_port`와 다음 reference 세 쌍을 정확히 한 번씩 요구한다: `p:cs-bf->p:cs-bof`, `p:cs-bf`, `p:cs-bof`. `pending_checks`는 `source_hardware_contact`, `rated_load`, `clearance`, `dynamic_reservation` 네 개를 정확히 한 번씩 요구하고, 확인된 전체 집합을 `handoff.pending_checks`로 반환한다. 순서 변경은 허용한다. 입력에 추가한 승인 이유를 출력으로 그대로 되돌리지 않는다.

자체 회귀는 수정 전에 17개 잘못된 출처 입력의 수락을 재현했다(`3dbb8a77-6d0e-4ac3-992e-3cc8c037ad92`). 수정 후 자체 51개와 인접 19개, 합계 **70개 통과**(`7d82a571-b629-43a6-8fe3-9ab7b2f6c790`). 변경하지 않은 독립 소비자 `/tmp/t7-postbf-consumer-final.cjs`의 **90개 검사 통과**, 지적된 다섯 입력 전부 거부를 결과 JSON에서 확인했다(`97bb9f01-79c8-46e1-95a4-da21434c836c/evidence/postbf-consumer-final.json`). 새 freeze가 이전 해시 목록을 대체한다.

수정 후 전체 타입 검사도 통과했다(`61c2a13d-ecae-4228-af8e-ede6440abd12`). `check-test-junk` 재검사도 지적 없이 통과했다(`46ab4651-ec45-4d5d-bbfe-d208221627f0`). 소스 원본·격리 원장 영수증·UI·기하 파일은 변경하지 않았다.
