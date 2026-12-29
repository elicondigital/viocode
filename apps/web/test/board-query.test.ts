import { describe, expect, it } from "vitest";
import { boardQuery, loadedColumnLimits } from "../src/board-query";

describe("board query", () => {
  it("encodes paging, filters, and per-column limits", () => {
    expect(boardQuery({ limit: 20, q: "needle" })).toBe("?limit=20&q=needle");
    expect(boardQuery({ limit: 20, offset: 20, status: "backlog" })).toBe("?limit=20&offset=20&status=backlog");
    expect(boardQuery({ limit: 20, limits: { backlog: 40, review: 20 } })).toBe("?limit=20&limits=backlog%3A40%2Creview%3A20");
    expect(loadedColumnLimits([{ id: "backlog", cards: new Array(35) }, { id: "done", cards: [] }])).toEqual({
      backlog: 35,
      done: 20,
    });
  });
});
