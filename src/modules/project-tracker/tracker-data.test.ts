import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  getProjectTrackerSummary,
  sprintTrackers,
  trackerCheckpoint,
} from "@/modules/project-tracker/tracker-data";

describe("project tracker data", () => {
  it("keeps the Markdown tracker and UI data synchronized", () => {
    const markdown = readFileSync(
      new URL("../../../docs/PROJECT_TRACKER.md", import.meta.url),
      "utf8",
    );
    const rows = markdown
      .split("\n")
      .filter((line) => line.startsWith("|"))
      .map((line) =>
        line
          .split("|")
          .slice(1, -1)
          .map((cell) => cell.trim()),
      )
      .filter((cells) =>
        /^(done|in_progress|planned|blocked)$/.test(cells[1] ?? ""),
      )
      .map((cells) => ({
        id: cells[0],
        status: cells[1],
        progress: Number(cells[2].replace("%", "")),
      }));
    const expected = [
      ...sprintTrackers,
      ...sprintTrackers.flatMap((sprint) => sprint.features),
    ].map(({ id, status, progress }) => ({ id, status, progress }));
    expect(rows).toEqual(expected);
    expect(markdown).toContain(trackerCheckpoint.validatedOn);
    expect(markdown).toContain(trackerCheckpoint.validationPr);
    expect(markdown).toContain(trackerCheckpoint.validationRun);
  });

  it("tracks delivered features without granting later-sprint authorization", () => {
    const summary = getProjectTrackerSummary();

    expect(summary.totalSprints).toBe(6);
    expect(summary.doneFeatures).toBe(
      sprintTrackers
        .flatMap((sprint) => sprint.features)
        .filter((feature) => feature.status === "done").length,
    );
    expect(sprintTrackers[1].status).toBe("done");
    expect(sprintTrackers[1].progress).toBe(100);
    expect(
      sprintTrackers[1].features.every(
        (feature) => feature.status === "done" && feature.progress === 100,
      ),
    ).toBe(true);
  });

  it("preserves Sprint 0 closure and keeps later sprints inactive", () => {
    const sprint = sprintTrackers[0];
    expect(sprint.status).toBe("done");
    expect(sprint.progress).toBe(100);
    expect(sprint.progress).toBe(
      Math.round(
        sprint.features.reduce((sum, feature) => sum + feature.progress, 0) /
          sprint.features.length,
      ),
    );
    expect(
      sprint.features
        .filter((feature) => feature.status !== "done")
        .map((feature) => feature.id),
    ).toEqual([]);
    expect(
      sprintTrackers
        .slice(3)
        .every(
          (sprint) => sprint.status === "planned" && sprint.progress === 0,
        ),
    ).toBe(true);
  });
  it("records accepted S2-D1 closure while invoices and installments await authorization", () => {
    const sprint = sprintTrackers[2];
    expect(sprint.status).toBe("in_progress");
    expect(sprint.progress).toBe(33);
    expect(
      sprint.features.map(({ id, status, progress }) => ({
        id,
        status,
        progress,
      })),
    ).toEqual([
      { id: "fee-configuration", status: "done", progress: 100 },
      { id: "invoices", status: "planned", progress: 0 },
      { id: "installments", status: "planned", progress: 0 },
    ]);
  });
  it("computes a quantitative global progress from feature progress", () => {
    const summary = getProjectTrackerSummary();

    expect(summary.totalFeatures).toBeGreaterThan(summary.doneFeatures);
    expect(summary.progress).toBeGreaterThan(0);
    expect(summary.progress).toBeLessThan(100);
  });
});
