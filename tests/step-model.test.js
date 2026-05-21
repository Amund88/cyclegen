import { describe, it, expect } from 'vitest';
import { createStep, validateStep, stepsToXmlDoc } from '../src/step-model.js';

describe('step-model', () => {
  it('creates a default step', () => {
    const step = createStep('CC_Chg');
    expect(step.id).toBeDefined();
    expect(step.type).toBe('CC_Chg');
    expect(step.params).toBeDefined();
    expect(step.label).toBe('Constant Current Charge');
  });

  it('validates required parameters', () => {
    const step1 = createStep('CC_Chg', { Curr: 0.5 }); // Missing Volt
    const errors1 = validateStep(step1);
    expect(errors1).toContain('Voltage limit is required for CC_Chg');

    const step2 = createStep('Rest'); // Rest requires Time
    const errors2 = validateStep(step2);
    expect(errors2).toContain('Time limit is required for Rest');

    const step3 = createStep('Cycle', { Start_Step: 1, Cycle_Count: 10 });
    const errors3 = validateStep(step3);
    expect(errors3.length).toBe(0);
  });

  it('converts an array of steps to an XML doc', () => {
    const steps = [
      createStep('Rest', { Time: 60 }),
      createStep('CCCV_Chg', { Volt: 4.2, Curr: 0.001, Stop_Curr: 0.0001 }),
      createStep('CC_DChg', { Volt: 2.5, Curr: 0.001 }),
      createStep('Cycle', { Start_Step: 1, Cycle_Count: 50 })
    ];

    const metadata = {
      Creator: 'TDD Test',
      Remark: 'Test run'
    };

    const doc = stepsToXmlDoc(steps, metadata, { Time: 1 }, { Volt_Upper: 4.3, Volt_Lower: 2.0 });
    
    // Check if the steps were correctly converted
    expect(doc.root.config.Head_Info.Creator['@_Value']).toBe('TDD Test');
    expect(doc.root.config.Step_Info['@_Num']).toBe(5); // 4 steps + End step
    expect(doc.root.config.Step_Info.Step1['@_Step_Type']).toBe(4);
    expect(doc.root.config.Step_Info.Step2['@_Step_Type']).toBe(7);
  });
});
