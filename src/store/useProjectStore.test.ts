import assert from 'node:assert/strict';
import { beforeEach, test } from 'vitest';

import { useProjectStore } from './useProjectStore';

function seed() {
  useProjectStore.getState().newProject();
  useProjectStore.getState().addAssetsAndSlides(
    [
      {
        id: 'asset1',
        name: 'slide1.png',
        kind: 'image',
        path: 'C:/demo/slide1.png',
        durationMs: 5000,
      },
    ],
    true
  );
  useProjectStore.setState({
    historyPast: [],
    historyFuture: [],
    pendingSnapshot: null,
    historyBatchSnapshot: null,
    dirty: false,
  });
}

beforeEach(() => {
  seed();
});

test('批量历史事务：多次修改合并为单条撤销记录', () => {
  const s = useProjectStore.getState();
  const clipId = s.project.timeline.mainTrack[0].id;
  const startLabel = s.project.timeline.mainTrack[0].label;
  const pastBefore = s.historyPast.length;

  s.beginHistoryBatch();
  useProjectStore.getState().updateMainClip(clipId, { label: '第一步' });
  useProjectStore.getState().updateMainClip(clipId, { durationMs: 8000 });
  useProjectStore.getState().updateMainClip(clipId, { label: '最终名称' });
  useProjectStore.getState().endHistoryBatch();

  assert.equal(useProjectStore.getState().historyPast.length, pastBefore + 1);
  assert.equal(useProjectStore.getState().project.timeline.mainTrack[0].label, '最终名称');
  assert.equal(useProjectStore.getState().project.timeline.mainTrack[0].durationMs, 8000);

  // 一次撤销即回到整个批次之前
  useProjectStore.getState().undo();
  assert.equal(useProjectStore.getState().project.timeline.mainTrack[0].label, startLabel);
  assert.equal(useProjectStore.getState().project.timeline.mainTrack[0].durationMs, 5000);

  // Ctrl+Y 重做恢复最终状态
  useProjectStore.getState().redo();
  assert.equal(useProjectStore.getState().project.timeline.mainTrack[0].label, '最终名称');
});

test('批量事务内无工程变更时不压入历史栈', () => {
  const pastBefore = useProjectStore.getState().historyPast.length;
  useProjectStore.getState().beginHistoryBatch();
  useProjectStore.getState().setPlayheadMs(1234);
  useProjectStore.getState().endHistoryBatch();
  assert.equal(useProjectStore.getState().historyPast.length, pastBefore);
});

test('restoreProjectSnapshot 可精确回退到目标快照并支持 redo', () => {
  const snap = useProjectStore.getState().project;
  useProjectStore.getState().updateMeta({ name: '改名之后' });
  assert.equal(useProjectStore.getState().project.meta.name, '改名之后');

  useProjectStore.getState().restoreProjectSnapshot(snap);
  assert.equal(useProjectStore.getState().project.meta.name, snap.meta.name);

  useProjectStore.getState().redo();
  assert.equal(useProjectStore.getState().project.meta.name, '改名之后');
});
