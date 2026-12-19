import { describe, expect, it } from "vitest"
import {
  autoSubmitMarginMs,
  clockOffsetMs,
  formatCountdown,
  peptidovkaTestCutoff,
  remainingTimeMs,
  withClockOffset,
} from "@/lib/test-clock"

const SERVER = "2026-01-01T12:00:00Z"
const DEADLINE = "2026-01-01T12:10:00Z"
const serverMs = Date.parse(SERVER)

describe("test clock", () => {
  it.each([0, 3_600_000, -3_600_000])("ignores a device skew of %d ms", (skew) => {
    const device = serverMs + skew
    const offset = clockOffsetMs(SERVER, device)
    expect(remainingTimeMs(DEADLINE, offset, device)).toBe(600_000)
  })

  it("stays correct after waiting on the list page", () => {
    const device = serverMs + 120_000
    const [view] = withClockOffset([{ serverNow: SERVER }], device)
    expect(remainingTimeMs(DEADLINE, view?.clockOffsetMs ?? 0, device + 540_000)).toBe(60_000)
  })

  it("falls back to the device clock on an unreadable server time", () => {
    expect(clockOffsetMs("", serverMs)).toBe(0)
  })

  it("does not submit a late start immediately", () => {
    expect(autoSubmitMarginMs(600_000)).toBe(30_000)
    expect(autoSubmitMarginMs(20_000)).toBe(0)
  })

  it("uses the whole window for a late start, including the boundary", () => {
    expect(autoSubmitMarginMs(60_000)).toBe(0)
    expect(autoSubmitMarginMs(0)).toBe(0)
    expect(autoSubmitMarginMs(-1)).toBe(0)
    expect(autoSubmitMarginMs(60_001)).toBe(30_000)
  })

  it("submits a late start at the deadline, inside the server grace", () => {
    // A test opened with 30 s left must fire at the deadline itself; the
    // server accepts answers until deadline + 60 s.
    const offset = clockOffsetMs(SERVER, serverMs + 5_000)
    const deadlineDevice = Date.parse(DEADLINE) - offset
    const autoAt = deadlineDevice - autoSubmitMarginMs(30_000)
    expect(autoAt).toBe(Date.parse(DEADLINE) - offset)
    expect(autoAt + 60_000).toBeGreaterThanOrEqual(Date.parse(DEADLINE))
  })
})

describe("formatCountdown", () => {
  it("shows m:ss under an hour", () => {
    expect(formatCountdown(65_000)).toBe("1:05")
    expect(formatCountdown(59 * 60_000 + 59_000)).toBe("59:59")
  })

  it("shows h:mm:ss from an hour up", () => {
    expect(formatCountdown(3_600_000)).toBe("1:00:00")
    expect(formatCountdown(23 * 3_600_000 + 58 * 60_000 + 58_000)).toBe("23:58:58")
  })

  it("rounds up and never goes negative", () => {
    expect(formatCountdown(1)).toBe("0:01")
    expect(formatCountdown(-5_000)).toBe("0:00")
  })
})

describe("Peptidovka test cutoff", () => {
  const personal = "2026-01-01T12:06:00Z"

  it("uses the earlier personal cutoff when the test window is longer", () => {
    expect(peptidovkaTestCutoff(DEADLINE, personal)).toEqual({
      deadlineMs: Date.parse(personal),
      isPersonal: true,
    })
  })

  it.each([undefined, null, "", "invalid", "2026-01-01T12:20:00Z"])(
    "keeps the existing availability window with personal cutoff %s",
    (value) => {
      expect(peptidovkaTestCutoff(DEADLINE, value)).toEqual({
        deadlineMs: Date.parse(DEADLINE),
        isPersonal: false,
      })
    },
  )

  it("gives the full personal budget when the cutoffs coincide", () => {
    expect(peptidovkaTestCutoff(DEADLINE, DEADLINE).isPersonal).toBe(true)
  })
})
