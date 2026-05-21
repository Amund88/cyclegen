import { startMethod, step, setRemarks, recordCondition, safetyLimit } from './neware-xml.js';

export function createStep(type, params = {}) {
  const labels = {
    'Rest': 'Rest',
    'CC_Chg': 'Constant Current Charge',
    'CC_DChg': 'Constant Current Discharge',
    'CV_Chg': 'Constant Voltage Charge',
    'CV_DChg': 'Constant Voltage Discharge',
    'CCCV_Chg': 'CC-CV Charge',
    'CCCV_DChg': 'CC-CV Discharge',
    'Cycle': 'Cycle Loop'
  };

  return {
    id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2),
    type,
    params,
    label: labels[type] || type
  };
}

export function validateStep(stepObj) {
  const errors = [];
  const { type, params } = stepObj;

  if (type === 'Rest' && params.Time === undefined) {
    errors.push('Time limit is required for Rest');
  }

  if (type.includes('CC_') && params.Volt === undefined) {
    errors.push(`Voltage limit is required for ${type}`);
  }

  if (type.includes('CV_') && params.Stop_Curr === undefined) {
    errors.push(`Stop Current is required for ${type}`);
  }
  
  if (type === 'Cycle') {
    if (params.Start_Step === undefined) errors.push('Start_Step is required for Cycle');
    if (params.Cycle_Count === undefined) errors.push('Cycle_Count is required for Cycle');
  }

  return errors;
}

export function stepsToXmlDoc(steps, metadata = {}, recordParams = {}, safetyParams = {}) {
  let doc = startMethod();
  
  if (Object.keys(metadata).length > 0) {
    doc = setRemarks(doc, metadata);
  }

  const RC = recordCondition(doc, recordParams);
  const SL = safetyLimit(doc, safetyParams);

  for (const stepObj of steps) {
    doc = step(stepObj.type, doc, { ...stepObj.params, RC, SL });
  }

  return doc;
}
