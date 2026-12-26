import { expect, it } from "vitest";
import { sandboxGuide } from "../src/lib/sandbox-guide";

it("quotes names and paths for the shell", () => {
  expect(sandboxGuide("todo-dev", "/Users/demo/it's here; rm x").map((s) => s.command)).toEqual([
    "sbx run --name todo-dev",
    "sbx exec -it todo-dev bash",
    `idea '/Users/demo/it'\\''s here; rm x'`,
  ]);
});

it("leaves out the project step without a folder", () => {
  expect(sandboxGuide("todo-dev", "")).toHaveLength(2);
});
