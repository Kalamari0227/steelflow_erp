const status = document.getElementById('status');
const select = document.createElement('select');
const label = document.createElement('label');
label.textContent = '설비 후보 ';
select.setAttribute('aria-label', '설비 후보');
select.disabled = true;
label.append(select);
status.before(label);

async function loadCandidates() {
  const response = await fetch('/assets/steelworks/task10-alloy/delivery.json');
  if (!response.ok) throw new Error('후보 목록을 열 수 없습니다.');
  const { assets } = await response.json();
  for (const asset of assets) {
    select.add(new Option(asset.owner + ' · ' + asset.variant, asset.owner));
  }

  async function renderSelected() {
    select.disabled = true;
    const asset = assets[select.selectedIndex];
    status.textContent = asset.owner + ' 원본 형상 불러오는 중';
    try {
      await window.alloyCandidate.inspectVariant(asset);
    } catch (error) {
      status.textContent = '검사 실패 · ' + error.message;
    } finally {
      select.disabled = false;
    }
  }

  select.addEventListener('change', renderSelected);
  await renderSelected();
}

try {
  await loadCandidates();
} catch (error) {
  status.textContent = '후보 목록 오류 · ' + error.message;
}
