import { create, act, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { ArkoMessageImages } from '../src/client/ArkoImageAttachments.js'
import { callArkme } from '../src/client/api.js'
import type { ArkmeContentBlock } from '../src/types.js'

vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: vi.fn(),
}))

it('retains repeated image positions and exposes a retry after delivery failure', async () => {
  const block: ArkmeContentBlock = { kind: 'image', mediaRef: 'owned', fileAssetUid: 'uid', fileName: 'photo.png', mimeType: 'image/png', size: 10, sortOrder: 0 }
  let renderer!: ReactTestRenderer
  await act(async () => { renderer = create(<ArkoMessageImages blocks={[block, block]} />) })
  expect(renderer.root.findAllByType('img')).toHaveLength(2)
  await act(async () => { renderer.root.findAllByType('img')[0]!.props.onError() })
  expect(renderer.root.findAllByType('img')).toHaveLength(1)
  const retry = renderer.root.findAllByType('button').find(button => button.children.join('').includes('点击重试'))!
  expect(retry).toBeDefined()
  await act(async () => { retry.props.onClick({ stopPropagation() {} }) })
  expect(renderer.root.findAllByType('img')).toHaveLength(2)
  expect(renderer.root.findAllByType('img')[0]!.props.src).toContain('retry=1')
  await act(async () => { renderer.unmount() })
})

it('renders file attachments as clickable cards with on-demand files.asset.resolve when mediaRef is absent and shows unavailable when fileAssetUid is empty', async () => {
  const mockCall = vi.mocked(callArkme)
  mockCall.mockReset()
  mockCall.mockResolvedValue({
    fileAssetUid: 'file-uid-on-demand',
    block: {
      kind: 'file',
      mediaRef: 'resolved-media-ref',
      fileAssetUid: 'file-uid-on-demand',
      fileName: 'report.pdf',
      mimeType: 'application/pdf',
      size: 2048,
      sortOrder: 0,
    },
  } as never)

  const onDemandFile: ArkmeContentBlock = {
    kind: 'file',
    mediaRef: '',
    fileAssetUid: 'file-uid-on-demand',
    fileName: 'report.pdf',
    mimeType: 'application/pdf',
    size: 2048,
    sortOrder: 0,
  }
  const unavailableFile: ArkmeContentBlock = {
    kind: 'file',
    mediaRef: '',
    fileAssetUid: '',
    fileName: 'deleted.txt',
    mimeType: 'text/plain',
    size: 512,
    sortOrder: 1,
  }
  let renderer!: ReactTestRenderer
  await act(async () => { renderer = create(<ArkoMessageImages blocks={[onDemandFile, unavailableFile]} />) })
  const cards = renderer.root.findAll(node => node.props['data-arkme-arko-file-card'] === 'true')
  expect(cards).toHaveLength(2)
  expect(cards[0]!.type).toBe('button')
  expect(cards[1]!.type).toBe('span')
  const text = JSON.stringify(renderer.toJSON())
  expect(text).toContain('report.pdf')
  expect(text).toContain('2.0 KB')
  expect(text).toContain('deleted.txt')
  expect(text).toContain('文件暂不可用')

  // Clicking on-demand file invokes files.asset.resolve with fileAssetUid instead of showing unavailable.
  await act(async () => { cards[0]!.props.onClick({ stopPropagation() {} }) })
  expect(mockCall).toHaveBeenCalledWith('files.asset.resolve', {
    fileAssetUid: 'file-uid-on-demand',
    fileNameHint: 'report.pdf',
    mimeHint: 'application/pdf',
  })
  await act(async () => { renderer.unmount() })
})
