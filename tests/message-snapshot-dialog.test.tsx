import { renderToStaticMarkup } from 'react-dom/server'
import TestRenderer, { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { ArkmeMessageSnapshotDialogContent, arkmeCanOpenMessageSnapshot, arkmeMessageSnapshotWaveformHeights } from '../src/client/ArkmeMessageSnapshotDialog.js'
import { ArkmeVoiceContent } from '../src/client/ArkmeVoiceContent.js'
import type { ArkmeTimelineItem } from '../src/types.js'

const item: ArkmeTimelineItem = {
  itemUid: 'snapshot-message-1',
  senderName: '测试用户',
  isMe: true,
  sendAtMillis: 1_786_000_000_000,
  title: '',
  textContent: '这是一条快记',
  status: 1,
  messageActionRef: 'arkme-message-action-v1.valid.signature',
}

describe('message snapshot dialog', () => {
  it('renders the persisted duration after details load and the captured duration while loading', () => {
    const loading = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={{ ...item, recordDurationMillis: 3_500 }} loading />)
    const loaded = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} detail={{
      itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'not-recorded',
      recordDurationMillis: 3_500, editDurationMillis: 1_500,
    }} />)
    expect(loading).toContain('00:03')
    expect(loaded).toContain('00:05')
  })

  it('makes a failed detail load explicit instead of presenting sparse timeline data as a snapshot', () => {
    const markup = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} loadError="完整记录读取失败，请稍后重试" />)

    expect(markup).toContain('这是一条快记')
    expect(markup).toContain('快记详情未加载成功：完整记录读取失败，请稍后重试')
    expect(markup).toContain('role="alert"')
    expect(markup).not.toContain('aria-label="快记统计"')
    expect(markup).not.toContain('aria-label="记忆快照"')
  })

  it('redacts cached message preview text, title, location, and player during revoked error and redacted retry loading without item', () => {
    const errorMarkup = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent
      loadError="隐私锁快记不能在 Arkme 插件中查看"
      onRetry={() => {}}
    />)

    expect(errorMarkup).toContain('快记详情未加载成功：隐私锁快记不能在 Arkme 插件中查看')
    expect(errorMarkup).toContain('role="alert"')
    expect(errorMarkup).toContain('重试')
    expect(errorMarkup).not.toContain('这是一条快记')
    expect(errorMarkup).not.toContain('aria-label="快记统计"')
    expect(errorMarkup).not.toContain('aria-label="记忆快照"')
    expect(errorMarkup).not.toContain('data-arkme-snapshot-waveform')
    expect(errorMarkup).not.toContain('<audio')

    const retryLoadingMarkup = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent loading />)
    expect(retryLoadingMarkup).toContain('正在读取快记')
    expect(retryLoadingMarkup).not.toContain('这是一条快记')
    expect(retryLoadingMarkup).not.toContain('aria-label="快记统计"')
    expect(retryLoadingMarkup).not.toContain('<audio')
  })

  it('only exposes the detail action when a current message carries a signed reference', () => {
    expect(arkmeCanOpenMessageSnapshot(item)).toBe(true)
    expect(arkmeCanOpenMessageSnapshot({ ...item, messageActionRef: undefined })).toBe(false)
    expect(arkmeCanOpenMessageSnapshot({ ...item, isMe: false })).toBe(false)
  })

  it('renders Flutter-compatible charging states and keeps zero percent visible', () => {
    const charging = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} detail={{
      itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'not-recorded',
      captureContext: { electric: 100, charge: 1 },
    }} />)
    const dischargingAtZero = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} detail={{
      itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'not-recorded',
      captureContext: { electric: 0, charge: 2 },
    }} />)
    const paused = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} detail={{
      itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'not-recorded',
      captureContext: { electric: 70, charge: 3 },
    }} />)

    expect(charging).toContain('100%（充电中）')
    expect(dischargingAtZero).toContain('0%')
    expect(dischargingAtZero).not.toContain('0%（充电中）')
    expect(paused).toContain('70%（暂停充电）')
  })

  it('distinguishes recorded, enabled-but-empty and disabled background sound states', () => {
    const recorded = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} backgroundSoundEnabled detail={{
      itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'available',
    }} />)
    const enabled = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} backgroundSoundEnabled detail={{
      itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'not-recorded',
    }} />)
    const disabled = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} onEnableBackgroundSound={() => {}} detail={{
      itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'disabled',
    }} />)
    expect(recorded).toContain('背景音暂不可播放')
    expect(enabled).toContain('未录制背景音')
    expect(disabled).toContain('未开启背景音')
    expect(disabled).toContain('去开启')

    const uploading = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} onEnableBackgroundSound={() => {}} detail={{
      itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'uploading',
    }} />)
    expect(uploading).toContain('背景音上传中...')
    expect(uploading).toContain('data-arkme-snapshot-bg-status="uploading"')
    expect(uploading).toContain('title="背景音上传中..."')
    expect(uploading).not.toContain('去开启')

    const failedDefault = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} detail={{
      itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'failed', backgroundSoundFailureCode: 'upload_expired',
    }} />)
    expect(failedDefault).toContain('背景音上传失败')
    expect(failedDefault).toContain('data-arkme-snapshot-bg-status="failed"')
    expect(failedDefault).toContain('title="背景音上传失败"')
    expect(failedDefault).not.toContain('去开启')

    const failedMissing = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} detail={{
      itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'failed', backgroundSoundFailureCode: 'source_missing',
    }} />)
    expect(failedMissing).toContain('背景音上传失败（原文件缺失）')

    const failedCancelled = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} detail={{
      itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'failed', backgroundSoundFailureCode: 'upload_cancelled',
    }} />)
    expect(failedCancelled).toContain('背景音上传已取消')
  })

  it('distinguishes microphone authorization states when background sound is enabled and routes actions cleanly', () => {
    const onEnable = vi.fn()
    const onAuthorize = vi.fn()
    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(<ArkmeMessageSnapshotDialogContent
        item={item}
        backgroundSoundEnabled
        backgroundSoundMicrophonePermission="prompt"
        onEnableBackgroundSound={onEnable}
        onAuthorizeBackgroundSound={onAuthorize}
        detail={{ itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'not-recorded' }}
      />)
    })
    const promptButtons = renderer.root.findAllByType('button')
    expect(promptButtons.map(node => node.children.join(''))).toEqual(['去授权›'])
    expect(renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent
      item={item}
      backgroundSoundEnabled
      backgroundSoundMicrophonePermission="prompt"
      onEnableBackgroundSound={onEnable}
      onAuthorizeBackgroundSound={onAuthorize}
      detail={{ itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'not-recorded' }}
    />)).toContain('未授权麦克风')
    act(() => { promptButtons[0]!.props.onClick() })
    expect(onAuthorize).toHaveBeenCalledTimes(1)
    expect(onEnable).not.toHaveBeenCalled()

    // Falls back to settings callback when onAuthorizeBackgroundSound is omitted.
    act(() => {
      renderer.update(<ArkmeMessageSnapshotDialogContent
        item={item}
        backgroundSoundEnabled
        backgroundSoundMicrophonePermission="prompt"
        onEnableBackgroundSound={onEnable}
        detail={{ itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'not-recorded' }}
      />)
    })
    act(() => { renderer.root.findAllByType('button')[0]!.props.onClick() })
    expect(onEnable).toHaveBeenCalledTimes(1)

    // Denied permission points user to settings instead of pretending background sound is off.
    act(() => {
      renderer.update(<ArkmeMessageSnapshotDialogContent
        item={item}
        backgroundSoundEnabled
        backgroundSoundMicrophonePermission="denied"
        onEnableBackgroundSound={onEnable}
        onAuthorizeBackgroundSound={onAuthorize}
        detail={{ itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'not-recorded' }}
      />)
    })
    const deniedButtons = renderer.root.findAllByType('button')
    expect(deniedButtons.map(node => node.children.join(''))).toEqual(['去设置›'])
    act(() => { deniedButtons[0]!.props.onClick() })
    expect(onEnable).toHaveBeenCalledTimes(2)
    expect(onAuthorize).toHaveBeenCalledTimes(1)
    act(() => { renderer.unmount() })

    const deniedMarkup = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent
      item={item}
      backgroundSoundEnabled
      backgroundSoundMicrophonePermission="denied"
      onEnableBackgroundSound={onEnable}
      detail={{ itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'not-recorded' }}
    />)
    expect(deniedMarkup).toContain('麦克风权限已拒绝')
    expect(deniedMarkup).toContain('去设置›')
    expect(deniedMarkup).not.toContain('未开启背景音')

    const unavailableMarkup = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent
      item={item}
      backgroundSoundEnabled
      backgroundSoundMicrophonePermission="unavailable"
      onEnableBackgroundSound={onEnable}
      detail={{ itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'not-recorded' }}
    />)
    expect(unavailableMarkup).toContain('当前环境不支持麦克风录音')
    expect(unavailableMarkup).not.toContain('去开启')
    expect(unavailableMarkup).not.toContain('去授权')
    expect(unavailableMarkup).not.toContain('去设置')

    // Mobile-recorded progressive states still take priority over local microphone permission state.
    const uploadingWhileUnauth = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent
      item={item}
      backgroundSoundEnabled
      backgroundSoundMicrophonePermission="prompt"
      onEnableBackgroundSound={onEnable}
      onAuthorizeBackgroundSound={onAuthorize}
      detail={{ itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'uploading' }}
    />)
    expect(uploadingWhileUnauth).toContain('背景音上传中...')
    expect(uploadingWhileUnauth).not.toContain('未授权麦克风')
    expect(uploadingWhileUnauth).not.toContain('去授权')

    // Available-but-unplayable media exposes an inline retry action when onRetry is provided.
    const onRetry = vi.fn()
    let retryRenderer!: TestRenderer.ReactTestRenderer
    act(() => {
      retryRenderer = TestRenderer.create(<ArkmeMessageSnapshotDialogContent
        item={item}
        backgroundSoundEnabled
        onRetry={onRetry}
        detail={{ itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'available', backgroundSoundUnresolved: true }}
      />)
    })
    const retryButtons = retryRenderer.root.findAllByType('button')
    expect(retryButtons.map(node => node.children.join(''))).toEqual(['重试'])
    act(() => { retryButtons[0]!.props.onClick() })
    expect(onRetry).toHaveBeenCalledTimes(1)
    act(() => { retryRenderer.unmount() })
  })

  it('renders a playable background waveform with no more than 30 bars', () => {
    const amplitudes = Array.from({ length: 61 }, (_, index) => index / 60)
    const markup = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} detail={{
      itemUid: item.itemUid,
      textContent: item.textContent,
      backgroundSound: 'available',
      backgroundSoundPlayback: {
        mediaRefs: ['opaque segment/1', 'opaque-segment-2'],
        amplitudes,
        durationSeconds: 6.2,
      },
    }} />)
    expect(markup).toContain('aria-label="播放背景音，时长 0:07"')
    expect(markup.match(/data-arkme-snapshot-waveform-bar="true"/g)).toHaveLength(30)
    expect(markup).toContain('/arkme-self/api/media?ref=opaque%20segment%2F1')
    expect(arkmeMessageSnapshotWaveformHeights(amplitudes)).toHaveLength(30)
  })

  it('preserves the mounted ArkmeVoiceContent audio instance when progressive background segments append to the playlist', () => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<ArkmeVoiceContent
        sourceKey="snapshot-background:rec-multi"
        playlist={['/arkme-self/api/media?ref=seg-1']}
        durationSeconds={4}
        contentLabel="背景音"
      />)
    })
    const initialAudio = renderer.root.findByType('audio')
    act(() => {
      renderer.update(<ArkmeVoiceContent
        sourceKey="snapshot-background:rec-multi"
        playlist={['/arkme-self/api/media?ref=seg-1', '/arkme-self/api/media?ref=seg-2']}
        durationSeconds={9}
        contentLabel="背景音"
      />)
    })
    // Prefix extension MUST keep the exact same mounted audio fiber instead of interrupting playback.
    expect(renderer.root.findByType('audio')).toBe(initialAudio)

    // Replacing segment 0 MUST remount cleanly.
    act(() => {
      renderer.update(<ArkmeVoiceContent
        sourceKey="snapshot-background:rec-multi"
        playlist={['/arkme-self/api/media?ref=seg-other']}
        durationSeconds={5}
        contentLabel="背景音"
      />)
    })
    expect(renderer.root.findByType('audio')).not.toBe(initialAudio)
    act(() => { renderer.unmount() })
  })

  it('does not offer microphone enablement to free or unresolved memberships', () => {
    const free = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent
      item={item}
      backgroundSoundEligibilityReason="membership-required"
      onEnableBackgroundSound={() => {}}
      detail={{ itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'disabled' }}
    />)
    const unknown = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent
      item={item}
      backgroundSoundEligibilityReason="membership-unavailable"
      onEnableBackgroundSound={() => {}}
      detail={{ itemUid: item.itemUid, textContent: item.textContent, backgroundSound: 'disabled' }}
    />)
    expect(free).toContain('免费版暂不支持背景音')
    expect(free).not.toContain('去开启')
    expect(unknown).toContain('暂时无法确认会员权益')
    expect(unknown).not.toContain('去开启')
  })
})

it('shows only recorded metadata, retaining creation without fabricating completion', () => {
  const markup = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item}
    createdAtMillis={item.sendAtMillis} backgroundSoundSupported={false} />)
  expect(markup).toContain('创建时间')
  for(const label of ['记录时长','查阅/回顾','分享','背景音','天气','海拔','移动状态','终端','设备电量','网络','归属日期','开始时间','完成时间','同步时间','未记录']) expect(markup).not.toContain(label)
  expect(markup).not.toContain('00:00');expect(markup).not.toContain('0次');expect(markup).not.toContain('去开启')
})

it('does not present a known initial duration as a complete total after an unmeasured edit',()=>{
 const html=renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} detail={{itemUid:'opaque',textContent:'',backgroundSound:'unknown',recordDurationMillis:0,durationState:'partial'}} />)
 expect(html).toContain('未完整记录')
})

it('keeps real zero values and uses only their available statistics',()=>{
 const html=renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} backgroundSoundSupported={false} detail={{itemUid:'opaque',textContent:'',backgroundSound:'unknown',recordDurationMillis:0,editDurationMillis:0,durationState:'complete',viewTimes:0,shareTimes:0,altitudeMeters:0,captureContext:{electric:0},locationCapture:{latitude:0,longitude:0,capturedAtMillis:1000,accuracyMeters:0}}} />)
 expect(html).toContain('00:00');expect(html).toContain('0次');expect(html).toContain('0%');expect(html).toContain('0m');expect(html).toContain('0.00000, 0.00000');expect(html).not.toContain('未记录')
})

it('uses the shared detail rows for a recalled message without showing an extra snapshot description', () => {
  const markup = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item}
    detail={{ itemUid: item.itemUid, textContent: '撤回之前的内容', backgroundSound: 'not-recorded', viewTimes: 0 }}
    historical recalledAtMillis={item.sendAtMillis + 60_000} />)
  for (const label of ['撤回之前的内容', '快记统计', '发送时间', '撤回时间', '0次']) expect(markup).toContain(label)
  expect(markup).not.toContain('发送时快照')
  expect(markup).not.toContain('去开启')
  const normal = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent item={item} />)
  expect(normal).not.toContain('撤回时间')
})

it('does not compute message statistics until a recalled note has loaded', () => {
  for (const props of [{ loading: true }, { metadataUnavailable: '原消息详情暂不可用' }, { loadError: '读取失败', onRetry: () => {} }]) {
    const markup = renderToStaticMarkup(<ArkmeMessageSnapshotDialogContent {...props} historical />)
    expect(markup).not.toContain('快记统计')
    expect(markup).not.toContain('记忆快照')
  }
})
