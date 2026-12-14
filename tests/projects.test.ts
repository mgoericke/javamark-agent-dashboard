import { describe, expect, it } from "vitest";
import { listProjects, matchesProject, resolveProjectFilter, sessionHref } from "@/lib/projects";

const api = { cwd: "/home/dev/work/todo-api", projectDir: "-home-dev-work-todo-api" };
const sub = { cwd: "/home/dev/work/todo-api/packages/server" };
const other = { cwd: "/home/dev/oss/todo-api" };
const blog = { cwd: "/home/dev/work/blog-engine" };

describe("matchesProject", () => {
  it("matches everything without a filter or with 'all'", () => {
    expect(matchesProject(blog)).toBe(true);
    expect(matchesProject(blog, "all")).toBe(true);
  });
  it("matches a path and the folders below it", () => {
    expect(matchesProject(api, "/home/dev/work/todo-api")).toBe(true);
    expect(matchesProject(api, "/home/dev/work/todo-api/")).toBe(true);
    expect(matchesProject(sub, "/home/dev/work/todo-api")).toBe(true);
    expect(matchesProject(blog, "/home/dev/work/todo-api")).toBe(false);
    expect(matchesProject({ cwd: "/home/dev/work/todo-api-v2" }, "/home/dev/work/todo-api")).toBe(false);
  });
  it("matches a bare name and the transcript folder name", () => {
    expect(matchesProject(api, "todo-api")).toBe(true);
    expect(matchesProject(other, "todo-api")).toBe(true);
    expect(matchesProject(blog, "todo-api")).toBe(false);
    expect(matchesProject(api, "-home-dev-work-todo-api")).toBe(true);
  });
});

describe("listProjects", () => {
  it("groups by cwd, counts, shortens home and disambiguates equal names", () => {
    const list = listProjects(
      [
        { ...api, lastActivityAt: "2026-12-02T00:00:00Z" },
        { ...api, lastActivityAt: "2026-12-05T00:00:00Z", live: true },
        { ...other, lastActivityAt: "2026-12-01T00:00:00Z" },
        { ...blog, lastActivityAt: "2026-12-03T00:00:00Z" },
        { projectDir: "-tmp-x" },
      ],
      "/home/dev",
    );
    expect(list.map((p) => [p.name, p.count, p.path, p.live])).toEqual([
      ["work/todo-api", 2, "~/work/todo-api", true],
      ["blog-engine", 1, "~/work/blog-engine", false],
      ["oss/todo-api", 1, "~/oss/todo-api", false],
      ["-tmp-x", 1, "-tmp-x", false],
    ]);
  });
});

describe("resolveProjectFilter / sessionHref", () => {
  it("prefers the URL, 'all' clears the server default", () => {
    expect(resolveProjectFilter("x", "y")).toBe("x");
    expect(resolveProjectFilter("all", "y")).toBeUndefined();
    expect(resolveProjectFilter(undefined, "y")).toBe("y");
    expect(resolveProjectFilter("", undefined)).toBeUndefined();
    expect(resolveProjectFilter("/a/b/", undefined)).toBe("/a/b");
  });
  it("keeps the filter in session links", () => {
    expect(sessionHref("abc", "/a b")).toBe("/?project=%2Fa+b&s=abc");
    expect(sessionHref("abc", undefined)).toBe("/?s=abc");
    expect(sessionHref(undefined, undefined)).toBe("/");
  });
});
