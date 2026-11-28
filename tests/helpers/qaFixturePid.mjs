export function readFixturePid(stream, { kind, expectedPid, onObservation = () => {}, onFailure = () => {}, timeoutMs = 1500 }) {
  return new Promise((resolve, reject) => {
    let bytes = Buffer.alloc(0), total = 0, received = false, failed = false;
    const timer = setTimeout(() => fail('PID_FRAME_TIMEOUT'), timeoutMs);
    function observe(code) { onObservation({ kind, code, received_bytes: total, raw_base64: bytes.toString('base64'), truncated: total > bytes.length }); }
    function fail(code) {
      if (failed) return;
      failed = true; clearTimeout(timer);
      const error = Object.assign(new Error(code), { code });
      try { observe(code); } catch (cause) { error.cause = cause; }
      reject(error); onFailure(error);
    }
    stream.on('data', chunk => {
      if (failed) return;
      const incoming = Buffer.from(chunk); total += incoming.length;
      bytes = Buffer.concat([bytes, incoming]).subarray(0, 1024);
      if (total > 1024) return fail('PID_FRAME_OVERSIZE');
      if (received) return fail('PID_FRAME_EXTRA');
      const newline = bytes.indexOf(10);
      if (newline < 0) return;
      if (newline !== bytes.length - 1) return fail('PID_FRAME_EXTRA');
      let record;
      try { record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, newline))); }
      catch { return fail('PID_FRAME_MALFORMED'); }
      const keys = kind === 'grandchild_ready' ? ['kind', 'pid'] : ['child', 'grandchild', 'kind'];
      if (!record || Array.isArray(record) || Object.keys(record).sort().join() !== keys.sort().join() || record.kind !== kind) return fail('PID_FRAME_SHAPE');
      const pids = kind === 'grandchild_ready' ? [record.pid] : [record.child, record.grandchild];
      if (!pids.every(pid => Number.isSafeInteger(pid) && pid > 0) || new Set(pids).size !== pids.length || pids[0] !== expectedPid) return fail('PID_FRAME_IDENTITY');
      received = true; clearTimeout(timer);
      try { observe('PID_FRAME_READY'); } catch { return fail('PID_FRAME_JOURNAL'); }
      resolve(record);
    });
    stream.once('end', () => { if (!received) fail('PID_FRAME_INCOMPLETE'); });
    stream.once('error', () => fail('PID_FRAME_STREAM'));
  });
}
