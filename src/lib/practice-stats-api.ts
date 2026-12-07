import { httpRequest } from "@/lib/http"

export interface AttemptStatRow {
  key: string
  label: string
  answered: number
  correct: number
}

export interface AttemptStats {
  answered: number
  correct: number
  byTopic: AttemptStatRow[]
  byTemplate: AttemptStatRow[]
  byUser: AttemptStatRow[]
}

/** Teacher-only aggregates over graded calculation attempts. */
export const practiceStatsApi = {
  attemptStats: (input: { topicId?: string; days?: number } = {}): Promise<AttemptStats> =>
    httpRequest<AttemptStats>("/api/cmd/attempt-stats", input),
}
