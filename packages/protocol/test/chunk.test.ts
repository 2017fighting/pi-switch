import { describe, expect, test } from "bun:test"
import {
  CHUNK_FRAME_THRESHOLD_BYTES,
  CHUNK_PART_MAX_BYTES,
  ChunkAssembler,
  checkWrite,
  chunkEncodedFrame,
  chunkPartSchema,
  chunkStartSchema,
  encodeChunked,
  readIncoming,
  type Envelope,
} from "../src/index"

function bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

/** Every wire frame a sender would put on the socket for one logical frame. */
function parsePieces(texts: string[]): Envelope[] {
  return texts.map((text) => JSON.parse(text) as Envelope)
}

function reassemble(texts: string[]): Envelope | undefined {
  const assembler = new ChunkAssembler()
  let frame: Envelope | undefined
  for (const text of texts) {
    const read = readIncoming(text, assembler)
    if (read === null) continue
    expect(read.ok).toBe(true)
    if (read.ok) frame = read.frame
  }
  return frame
}

describe("chunking a frame that outgrows one message", () => {
  test("a frame within the threshold is one message, unchanged", () => {
    const frame = { v: 1, type: "instance.left", seq: 2, instanceId: "i", reason: "gone" }
    const pieces = encodeChunked(frame)
    expect(pieces).toEqual([JSON.stringify(frame)])
    expect(reassemble(pieces)).toEqual(frame)
  })

  test("a history page over the threshold becomes a start and 64 KiB parts", () => {
    const frame = {
      v: 1,
      type: "history.page",
      requestId: "req-1",
      instanceId: "instance-1",
      records: [{ kind: "message", at: 1, blocks: [{ type: "text", text: "x".repeat(300_000) }] }],
      leafId: null,
      entryCount: 1,
      hasOlder: false,
      truncatedByBytes: false,
    }

    const pieces = parsePieces(encodeChunked(frame))
    const start = pieces[0]
    expect(start).toMatchObject({ v: 1, type: "chunk.start", total: pieces.length - 1 })
    expect(checkWrite(chunkStartSchema, start)).toBe(true)

    const parts = pieces.slice(1)
    for (const [index, part] of parts.entries()) {
      expect(part).toMatchObject({ v: 1, type: "chunk.part", chunkId: start?.chunkId, index })
      expect(checkWrite(chunkPartSchema, part)).toBe(true)
      expect(bytes(String(part.data))).toBeLessThanOrEqual(CHUNK_PART_MAX_BYTES)
    }

    expect(reassemble(encodeChunked(frame))).toEqual(frame)
  })

  test("the threshold is family-agnostic: an opaque plugin payload is split the same way", () => {
    const frame = {
      v: 1,
      type: "plugin.preview.render",
      requestId: "interaction-1",
      payload: { markdown: "# preview\n".repeat(40_000) },
    }
    expect(bytes(JSON.stringify(frame))).toBeGreaterThan(CHUNK_FRAME_THRESHOLD_BYTES)
    const pieces = encodeChunked(frame)
    expect(pieces.length).toBeGreaterThan(1)
    expect(reassemble(pieces)).toEqual(frame)
  })

  test("an instance snapshot is split by the same threshold", () => {
    const frame = {
      v: 1,
      type: "instance.snapshot",
      seq: 3,
      instanceId: "instance-1",
      sessionId: "session-1",
      leafId: null,
      entryCount: 4,
      complete: true,
      records: [{ kind: "message", at: 1, blocks: [{ type: "text", text: "y".repeat(280_000) }] }],
    }
    expect(reassemble(encodeChunked(frame))).toEqual(frame)
  })

  test("a split never breaks a multi-byte character", () => {
    const frame = {
      v: 1,
      type: "plugin.notice",
      payload: { text: "🧭".repeat(80_000) },
    }
    const pieces = encodeChunked(frame)
    for (const text of pieces.slice(1)) {
      const part = JSON.parse(text) as Envelope
      expect(bytes(String(part.data))).toBeLessThanOrEqual(CHUNK_PART_MAX_BYTES)
    }
    expect(reassemble(pieces)).toEqual(frame)
  })

  test("the reader ignores unknown fields on a chunk frame", () => {
    const encoded = JSON.stringify({ v: 1, type: "chunk.start", chunkId: "c1", total: 1, extra: true })
    const assembler = new ChunkAssembler()
    const start = readIncoming(encoded, assembler)
    expect(start).toBeNull()

    const read = readIncoming(
      JSON.stringify({ v: 1, type: "chunk.part", chunkId: "c1", index: 0, data: '{"v":1,"type":"heartbeat"}' }),
      assembler,
    )
    expect(read).toEqual({ ok: true, frame: { v: 1, type: "heartbeat" } })
  })

  test("a part without its start is rejected rather than buffered", () => {
    const assembler = new ChunkAssembler()
    const read = readIncoming(
      JSON.stringify({ v: 1, type: "chunk.part", chunkId: "missing", index: 0, data: "{}" }),
      assembler,
    )
    expect(read).toEqual({ ok: false, code: "invalid_envelope" })
  })

  test("a chunk id can be chosen by the sender", () => {
    const frame = { v: 1, type: "plugin.notice", payload: { text: "z".repeat(300_000) } }
    const pieces = parsePieces(chunkEncodedFrame(JSON.stringify(frame), "fixed-id"))
    expect(pieces[0]).toMatchObject({ type: "chunk.start", chunkId: "fixed-id" })
    expect(pieces[1]).toMatchObject({ type: "chunk.part", chunkId: "fixed-id" })
  })
})
