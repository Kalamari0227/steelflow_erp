# 미니어처 공장 이야기와 카메라 판독 계약

기준일 2026-11-06. 사용자 확정 방향은 **WareTrack처럼 밝고 정돈된 게임형 미니어처이며 설비와 동작을 구체적으로 표현**하는 것이다. 이 문서와 [기계 판독 rubric](../shared/miniature-visual-rubric.json)은 제작·검수 지시다. 새 runtime 화면·연속 동작·기구 접촉을 확인한 보고가 아니다. `visual_approval=pending_task6_actual_pixels`를 유지한다. Task6의 실제 픽셀 검토 이후에도 전체 제품·자산·운영 수락은 각각 후속 작업과 독립 최종 게이트가 소유한다.

[공통 tokens와 parser](../src/operations/scene/visualTokens.ts)의 palette/materials/lighting/labels/overlay/camera/motion을 공유한다. `parseMiniatureVisualRubric`은 아래 6이야기·각 before/work/after·20제품 연결·등록 variant·필수 rubric을 검사한다. `variant_ids`는 구도를 설명하는 등록 예시이며 그 몇 개의 제작 완료나 전체 자산 승인을 뜻하지 않는다. 모든 실제 kind/variant/placement에는 [자산 규칙](ASSET_STANDARD.md)과 기존 [visual matrix](../shared/visual-review-matrix.json)의 개별 검수가 여전히 필요하다.

## 참조를 적용하는 방법

이 작업에서 warehouse frame01/06/08/18과 A/B/C를 직접 보았다. frame01은 밝은 바닥·청색 외피·황색 운반 주체·재료의 대비, frame06은 fork/소재/도크를 함께 읽는 구도, frame08은 회차와 다음 목적지, frame18은 레벨러·차량·화물 형상을 참고했다. 넓은 카드, 굵은 파란 경로, 장식 재고 복제는 채택하지 않는다. A는 전체 공장과 원료/제품 부두, B는 교통수단별 망·대기·복귀, C는 같은 HR hall의 지붕 절개와 긴 작업축을 유지하는 근거다. 실사 텍스처나 높은 polygon 수 자체는 수락 요건이 아니다. 기능이 분명한 절차적 mesh도 허용한다.

- 창고 참조: [frame01](../.omo/evidence/warehouse-reference-20261106/frame-01.jpg), [frame06](../.omo/evidence/warehouse-reference-20261106/frame-06.jpg), [frame08](../.omo/evidence/warehouse-reference-20261106/frame-08.jpg), [frame18](../.omo/evidence/warehouse-reference-20261106/frame-18.jpg).
- 기능 밀도 참조: [A 조감](../design/mockups/2026-10-25/a-miniature-overview.png), [B 운영 지도](../design/mockups/2026-10-25/b-operations-map.png), [C 소재 추적](../design/mockups/2026-10-25/c-material-follow.png).
- 공개 공정: [출처 목록](evidence/posco-reference/README.md)과 [20제품 의미·출처 제한](FACTORY_PROCESS_REFERENCES.md). 이번 작업에서는 HR·용융도금·GO·STS 냉연·Ti 냉연 로컬 그림을 직접 다시 보았다. 나머지는 보존된 출처 연결이며 새 직접 열람·외부 생방문을 주장하지 않는다.
- 과거 실제 비교 화면: [조감](../.omo/evidence/visual-realignment-20261106/integration/12-overview-fitted-final.png), [HR](../.omo/evidence/visual-realignment-20261106/integration/09-hr-unobstructed-final.png). 이번 작업에서 직접 다시 열람하지 않았으며 새 소스의 성공 증거로 사용하지 않는다.

`.omo/evidence/...` 링크는 원 프로젝트 루트 `<project-root>`의 보존 경로다. QA worktree에 과거 증거를 재귀 복사하지 않는다. 원본 MP4(72.25초)와 A/B/C 원본 경로는 승인 계획 Scope에 보존돼 있다. 추출 프레임 관찰을 영상 재생·연속 동작 검증으로 바꾸지 않는다. 공개 도식은 제조 개념 근거이고 치수·축·속도·SOP는 합성이다. HGI 전용 도식은 미확인, Ti ingot 이전은 외부 조달이다.

## 모든 컷의 공통 구도

물리 공간은 m/Y-up/+X전방, `physicalScale=1`, 소재 치수는 mm/1000이다. 작은 strip을 굵게 만들거나 hall·다른 공정을 축소하지 않는다. 읽기 개선은 카메라 fit/orbit, 같은 root의 roof shell 숨김, 얇은 outline/ID callout 순서로 수행한다. callout은 실제 작업기구·다음 목적지가 계속 가려진 상태를 통과시키지 못한다. roof를 숨겨도 내부 부품·소켓·지지·충돌·선택·시계는 같다.

| 뷰 | camera target과 fit | safe area·가림 수락 |
| --- | --- | --- |
| overview | 실제 전체 zone bounds + 선택 ID anchor. 초기 elevation42°/padding12%. 모든 zone을 같은 세계 안에 맞추며 선택 marker는 하나다. | 1920×1080에서 패널·toolbar·control을 제외한 safe rect에 모든 zone과 선택 ID가 들어간다. 개별 소재의 실제 두께는 stage/detail로 확인한다. |
| stage | 현재 actor 작업부 + 실제 material + 다음 receiving/work port의 합집합. 초기 follow38°/padding18%를 출발값으로 사용한다. | 세 대상이 동시에 safe rect에 있고 roof·라벨·패널에 가리지 않아야 한다. 먼 next target도 화면 밖 화살표만으로 대신하지 않는다. |
| detail | 실제 접점·소재 전후 형상·moving/fixed working parts와 다음 받침. 초기 detail32°/padding15%. | 접점과 기구가 실제 픽셀에서 구별돼야 한다. front/side/rear는 같은 run/revision/bundle/source/sim_ms다. 전체 맥락으로 돌아가도 identity를 보존한다. |

패널 기본248px/여백16px, scene 가용 폭80% 이상. 1280px 이하 또는 fit 불가 시 패널을 접거나 아래로 이동한다. 390×844에서도 선택 작업을 덮지 않는다. 라벨 기본12px/선택14px·최대160px/2줄·gap8px·불투명 배경0, 조감 최대8개는 초기 예산이다. 라벨을 숨겨도 접근 가능한 표·검색·상태 문구는 남긴다. 확대·pan·orbit·재추적은 버튼과 keyboard 대안이 있고 업무·시간을 바꾸지 않는다.

모든 컷에서 **normal**은 서버가 확인한 phase/pose/custody에 따른 실제 작업이다. **blocked**는 같은 실제 위치·지지·attachment를 고정하고 경고 glyph+원인 문구를 표시한다. 다음 작업점은 보이되 인계를 실행하지 않는다. waiting도 이유와 정지, pause는 pose 고정, resume은 같은 상태에서 연속, stale/offline은 마지막 확인 상태 고정이다. 장식 왕복·빈차 소실·reset으로 복구를 꾸미지 않는다.

## before → work → after 이야기

아래 각 행은 JSON의 동일 `id`에 대응한다. 각 칸의 순서는 **actor / material / next target → 실제 행동**이다. 모든 beat는 위 overview/stage/detail 세 구도를 갖고, JSON에 개별 camera target·normal/blocked 원인을 기록한다.

| 이야기·주 참조 | before | work | after |
| --- | --- | --- | --- |
| `overview` · frame01/A/B | 하역기·대기fleet / 입고 lot / receiving·원료장 → 전 구역과 선택 위치 fit | 현재 설비·운반주체 / 같은 material 또는 명시 child / 다음 route work port → 현재 작업과 전역 위치 동시 설명 | 검사·포장·출하fleet / 해제된 제품 / 선택 mode 고객 → 출하/인수와 빈차 복귀 맥락 |
| `hr` · C/[HR](evidence/posco-reference/hot-rolled.png)·[plate](evidence/posco-reference/plate.png)·[wire](evidence/posco-reference/wire-rod.png) | carrier·장입 기구 / slab 또는 해당 bloom/billet / furnace entry → 정렬·지지·장입 | rolls·guides·headers / strip·plate·wire / coiler·bed·laying head → 실제 bite·형상변화·냉각·권취 | wrapper·coilcar 또는 제품별 인계 기구 / 지지된 출력 / 검사 또는 후공정 entry → grip/lift/lower/release |
| `finishing` · frame06/[CR](evidence/posco-reference/cold-rolled.png)·[도금](evidence/posco-reference/coated.png)·[EG](evidence/posco-reference/electrogalvanized.png)·[GO](evidence/posco-reference/electrical.png)·[NGO](evidence/posco-reference/electrical-non-oriented.png) | coilcar·uncoiler / 실제 thin strip와 coil / weld·looper·전처리 nip → 안착·고정·풀기 | 해당 bath/stand/nozzle/anneal / 연속 strip / 실제 다음 처리부 → submerged path·고정 Air Knife gas wiping·각 소둔 표현 | shear·rewinder·probe / coil 또는 cut child / 품질·격리·포장·다음entry → 절단/권취와 한 custody 인계 |
| `sts-ti` · [STS](evidence/posco-reference/stainless.png)·[STS CR](evidence/posco-reference/stainless-cold.png)·[Ti](evidence/posco-reference/titanium.png)·[Ti CR](evidence/posco-reference/titanium-cold.png) | STS EAF/AOD/caster 또는 Ti press/anvil/manipulator / melt·slab 또는 구매ingot / 각 rolling entry → 실제 투입 | CAF/HAPL/CAPL·shot blast 또는 Ti stand/VAF/TLL / 각 coil·plate / 선택 분기 → 재료·공정별 실제 기구 구별 | 해당 TLL/STL/SHL shear/leveler/grip / coil·skelp·sheet·plate / 품질 support → 분기 출력 형태와 접점 인계 |
| `receipt` · frame01/06/18/B | 선박·truck·rail·crane / 원료·구입재 / raw berth 또는 계량/검수점 → 실제 도착·정차 | grab/hoist/lift / 같은 receipt lot / hopper·belt·cradle → 검사·계량 후 lift/dump/lower/release | stacker/reclaimer/belt·carrier / 승인 stock / 실제 제조entry → stock와 동일소재 feed, fleet 빈차복귀 |
| `dispatch` · frame08/18/B | probe·wrapper·crane·배차fleet / 할당 제품 / 선택 ROAD/RAIL/SEA 적재점 → 검사·포장·창고·대기 | mode별 crane/flatbed/shunter/wagon/ship / 지지·결박 하중 / gate·reservedblock·항로 → 실제 상차·편성·survey·이동 | 고객 하역기·lastmilefleet / 같은 lineage 물량 / 고객support·빈차대기점 → 하역·검수·인수 후 빈차복귀 |

HR before의 blocked 예는 entry 점유/가열조건 미충족, work는 출측 점유/stand 고장, after는 품질대기/받는 cradle 점유다. finishing은 mandrel 미체결·bath 자격·downstream 점유·품질 HOLD, STS/Ti는 투입 미입고·VAF/HAPL 미자격·검사 HOLD, receipt는 berth/계량/검수/overload·receiving 점유, dispatch는 미포장·미결박·rail block·berth wait·고객 거절을 해당 실제 위치에 표시한다. 품질 HOLD나 고객 미인수 물량을 `fulfilled`로 바꾸지 않는다.

## 20제품 전수 연결과 동일 품질

모든 행은 `overview`+`receipt`+`dispatch`와 아래 제조 이야기를 공유한다. 원문 17데모와 승인 20제품의 분모를 혼동하지 않는다. 같은 품질은 silhouette·구조·working parts·지지·재질·인계·근접 판독을 뜻하며 polygon 수를 같게 할 필요는 없다. 각 제품·신규 variant·원거리 hall에도 모두 적용한다.

| 제품 | 제조 이야기 | 반드시 구별할 출력·분기 |
| --- | --- | --- |
| slab | hr | 연주·절단·냉각 slab, 반제품 판매 또는 HR/plate 공급 |
| bloom | hr | bloom caster 출력, 판매 또는 billet/wire 계열 공급 |
| billet | hr | billet caster 출력과 bloom→billet 압연 구분 |
| hr | hr | slab→가열/조/사상/냉각/권취, 판매/후공정 공급 |
| plate | hr | 냉각대·절단·열처리·교정·마킹·UT, 지지된 plate |
| wire | hr | bloom/billet→wire mill·가위·laying head·냉각·검사 |
| cr | finishing | pickling/cleaning/anneal/temper와 HR→CR coil |
| gi | finishing | CR 기재 도금·Air Knife·냉각, 합금화 강제 없음 |
| ga | finishing | Air Knife→합금화→냉각 순서 |
| hgi | finishing | HR 기재, CR 경유 강제 없음; 공유 도식 adaptation |
| eg | finishing | 전해 cell·phosphate/anti-fingerprint·oven/cooler |
| go | finishing | 탈탄·base coating·bell 고온소둔·평탄화·절연·자구처리 |
| ngo | finishing | 예비/최종소둔·절연, GO 전 공정 강제 없음 |
| sts-hr | sts-ti | STS EAF/AOD·연주·열연·CAF/HAPL/shot blasting |
| sts-cr | sts-ti | 냉간압연·CAPL·조질·TLL/STL coil/절단 |
| sts-plate | sts-ti | plate rolling/leveling/cooling/cutting/heat treatment |
| ti-hr | sts-ti | 구매ingot→단조→열연/HAPL, 외부 조달 경계 |
| ti-cr | sts-ti | cold rolling/VAF/TLL 후 coil 잔류 |
| ti-sheet | sts-ti | TLL 이후 SHL sheet 또는 route의 STL skelp 분기, STL→SHL 유일경로 금지 |
| ti-plate | sts-ti | 단조·압연·소둔·산세·교정 plate |

## 검증 경계와 후속 전달

기계 판독 차원은 silhouette/structure/mechanism/support/materials/handoff/close_readability/three_angles/states/single_material/same_world/labels/transport_modes/identity_lod/accessibility/camera_readability 전부다. 기존 자산 matrix의 12차원 접수 계약을 약화하거나 자동 승인하지 않는다. 추가 4차원은 이번 설계 rubric에서 구조·인계·근접·카메라 책임을 명시한다.

`validateMiniatureFraming`은 viewport/safeRect·projected targets·occluders와 confirmed/observed stamp를 받는다. 등록된 모든 zone과 하나의 ID marker(overview), actor/material/next_target(stage), 추가 contact(detail)를 요구하며 scale≠1, mm변환 변경, 누락·가림·safeRect 밖·패널 겹침·run/revision/bundle/source/time 불일치를 거절한다. 이 함수는 관측값의 진실성·실제 픽셀·기구 접촉을 검사하지 않는다. 아직 renderer/QA runner에 연결하지 않았으며 후속 Task6/20이 실제 scene 관측을 연결한다.

Task6은 현재 소스의 1920×1080/390×844 pixels·scene nodes·API와 연속 영상을 독립 검수한다. geometry/소켓≤1cm·single custody·전체 20경로·교통수단·상태·LOD는 해당 후속 작업의 실제 근거도 필요하다. synthetic unit fixture, 참조 이미지, 문서, JSON parser 통과로 style PASS를 만들지 않는다. 최종 evidence는 관리 run의 `.artifacts/runs/<id>/evidence/`에 두며 기존 실패·원본을 보존한다.

실행: `npm test -- src/operations/scene/miniatureVisual.test.ts -t "all_storyboards_and_tokens"` 및 `-t "reject_physical_scale_or_missing_rubric"`. 두 시나리오 이름은 하나의 design admission suite에 붙어 있어 어느 명령도 관련 양성/음성 사례를 생략하지 않는다. 테스트는 source/prose grep이 아니라 실제 parser·framing validator의 수락/거절 결과를 검사한다. 실행 결과와 기존 regression 실패는 별도 관리 run 기록을 따른다.
