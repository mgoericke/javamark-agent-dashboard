import { expect, test } from "vitest";
import { modelTrail, readReasons } from "../src/lib/model-trail";
import type { SessionEvent } from "../src/lib/schema";

test("models come from the transcript without routing data", () => {
  const turns = modelTrail([
    {kind:"user_prompt", id:"1"},
    {kind:"assistant_message", model:"a"},
    {kind:"token_usage", model:"a"},
    {kind:"assistant_message", model:"sub",agentId:"worker"},
    {kind:"user_prompt", id:"2"},
    {kind:"token_usage", model:"b"},
  ] as SessionEvent[]);
  expect(turns).toEqual([{id:"1",models:["a"]},{id:"2",models:["b"]}]);
});

test("routing is optional and matched by both IDs", () => {
  const row = {event:"routing.decision",version:1,sessionId:"s",messageId:"1",reason:"quota_reserve"};
  const text = [row,{...row,sessionId:"other",reason:"bad"},{...row,version:2,reason:"bad"},{...row,messageId:"2"}]
    .map(x=>JSON.stringify(x)).join("\n")+"\n{";
  expect([...readReasons(text,"s",[{id:"1",models:[]}])]).toEqual([["1","quota reserve"]]);
});
