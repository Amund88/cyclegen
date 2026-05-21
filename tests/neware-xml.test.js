import { describe, it, expect } from 'vitest';
import { 
  setVal, 
  startMethod, 
  setRemarks,
  recordCondition,
  safetyLimit,
  step,
  writeXml 
} from '../src/neware-xml.js';

describe('neware-xml engine', () => {
  it('correctly scales values (setVal)', () => {
    expect(setVal('Volt', 4.2)).toEqual({ '@_Is_Select': 1, '@_Value': 42000 }); // 4.2 * 1E4
    expect(setVal('Curr', 0.001)).toEqual({ '@_Is_Select': 1, '@_Value': 1000 }); // 0.001 * 1E6
    expect(setVal('Time', 2)).toEqual({ '@_Is_Select': 1, '@_Value': 2000 }); // 2 * 1E3
    expect(setVal('Cap', 1)).toEqual({ '@_Is_Select': 1, '@_Value': 3600000000 }); // 1 * 1E6 * 3600
  });

  it('can start a method from baseline', () => {
    const doc = startMethod();
    expect(doc.root).toBeDefined();
    expect(doc.root.config.Head_Info).toBeDefined();
  });

  it('sets metadata remarks', () => {
    let doc = startMethod();
    doc = setRemarks(doc, { Creator: 'Tester', Remark: 'Test method' });
    expect(doc.root.config.Head_Info.Creator['@_Value']).toBe('Tester');
    expect(doc.root.config.Head_Info.Remark['@_Value']).toBe('Test method');
  });

  it('can create a multi-step method', () => {
    let doc = startMethod();
    
    const RC = recordCondition(doc, { Time: 2 });
    const SL = safetyLimit(doc, { Volt_Upper: 5, Volt_Lower: 0 });

    doc = step('Rest', doc, { Time: 3600, RC, SL });
    doc = step('CCCV_Chg', doc, { Volt: 4, Curr: 0.001, Stop_Curr: 0.0001, RC, SL });
    doc = step('Rest', doc, { Time: 60, RC, SL });
    doc = step('CC_DChg', doc, { Volt: 2, Curr: 0.001, RC, SL });
    doc = step('Cycle', doc, { Start_Step: 2, Cycle_Count: 100, RC, SL });

    // Originally, baseline has 1 step (which is the End step)
    // After adding 5 steps, it should have 6 steps.
    expect(doc.root.config.Step_Info['@_Num']).toBe(6);
    expect(doc.root.config.Step_Info.Step1['@_Step_Type']).toBe(4); // Rest
    expect(doc.root.config.Step_Info.Step2['@_Step_Type']).toBe(7); // CCCV_Chg
    expect(doc.root.config.Step_Info.Step3['@_Step_Type']).toBe(4); // Rest
    expect(doc.root.config.Step_Info.Step4['@_Step_Type']).toBe(2); // CC_DChg
    expect(doc.root.config.Step_Info.Step5['@_Step_Type']).toBe(5); // Cycle
    expect(doc.root.config.Step_Info.Step6['@_Step_Type']).toBe(6); // End (template default)
  });

  it('generates a valid XML string', () => {
    let doc = startMethod();
    doc = step('Rest', doc, { Time: 60 });
    const xml = writeXml(doc);
    expect(xml).toContain('<?xml version="1.0" encoding="GB2312" ?>');
    expect(xml).toContain('<config version="15" type="Step File">');
    expect(xml).toContain('Step_Type="4"'); // Check for attribute instead of tag
  });
});
