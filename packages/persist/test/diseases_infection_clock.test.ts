import { describe, expect, it } from "vitest";
import { defineComponent, World } from "@engine/core";
import * as G from "@engine/gameplay";
import { decodePlayerInto, encodePlayer } from "../src/index.js";
import { oldSchemaOf } from "../src/migrate.js";

describe("ADR-280 infection clock persistence",()=>{
  it.each([false,true])("legacy Diseases before infectionHz (also before careTicks=%s) retains disease and clock",beforeCare=>{
    const missing=beforeCare?["careTicks","infectionHz"]:["infectionHz"];
    const Old=defineComponent("Diseases",oldSchemaOf(G.Diseases.schema,missing),{networked:true,persistent:true});
    const a=new World();a.register(Old);const p=a.create(),defs=G.defaultDefs(),slot=defs.diseaseIndex("wound_infection")+1;
    a.add(p,Old,{disease:[slot,0,0,0,0,0,0,0],untilTick:[18000,0,0,0,0,0,0,0],...(beforeCare?{}:{careTicks:25})} as never);
    const bytes=encodePlayer(a,p),b=new World();G.installGameplay(b,{});const q=G.spawnPlayer(b,{x:0,y:0});
    const decoded=decodePlayerInto(b,q,bytes);expect(decoded.migrated).toContain("Diseases");expect(G.hasDisease(b,q,"wound_infection")).toBe(true);
    expect(b.getField(q,G.Diseases,"careTicks")).toBe(beforeCare?0:25);
    // ADR-872: the wound-infection clock is durationSeconds (now 1200 s) back from untilTick, so a legacy record with
    // untilTick 18000 (= the old 900 s duration) is already (1200 - 900) s into the track at tick 0.
    const hz=20,legacyElapsed=(defs.diseases[defs.diseaseIndex("wound_infection")]!.durationSeconds*hz-18000)/hz;
    b.tick=0;expect(G.infectionTier(b,q)).toBe(legacyElapsed>=G.INFECTION_FESTERING_SECONDS?"festering":"infected");
    b.tick=Math.ceil((G.INFECTION_FESTERING_SECONDS-legacyElapsed)*hz);expect(G.infectionTier(b,q)).toBe("festering");
    b.tick-=1;expect(G.infectionTier(b,q)).toBe("infected");
    b.tick=Math.ceil((G.INFECTION_SEPTIC_SECONDS-legacyElapsed)*hz);expect(G.infectionTier(b,q)).toBe("septic");
    b.tick-=1;expect(G.infectionTier(b,q)).toBe("festering");
  });
  it("a 10Hz infection keeps its stage and rate through the real player codec",()=>{
    const a=new World();G.installGameplay(a,{});const p=G.spawnPlayer(a,{x:0,y:0});G.contractDisease(a,p,"wound_infection",.1);a.tick=(G.INFECTION_FESTERING_SECONDS+40)*10; // past festering, before septic (ADR-872: 360 s / 720 s)
    const bytes=encodePlayer(a,p),b=new World();G.installGameplay(b,{});const q=G.spawnPlayer(b,{x:0,y:0});b.tick=a.tick;decodePlayerInto(b,q,bytes);
    expect(b.getField(q,G.Diseases,"infectionHz")).toBe(10);expect(G.infectionTier(b,q)).toBe("festering");
    b.tick=G.INFECTION_SEPTIC_SECONDS*10;expect(G.infectionTier(b,q)).toBe("septic");
    b.tick-=1;expect(G.infectionTier(b,q)).toBe("festering");
  });
});
