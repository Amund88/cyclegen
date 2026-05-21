import { XMLParser, XMLBuilder } from 'fast-xml-parser';
import { BASELINE_XML } from './baseline-template.js';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseAttributeValue: true
});

const builder = new XMLBuilder({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  format: true,
  suppressEmptyNode: true
});

export function readXml(xmlString) {
  return parser.parse(xmlString);
}

export function writeXml(doc) {
  // fast-xml-parser doesn't output the xml declaration by default
  const xml = builder.build(doc);
  return `<?xml version="1.0" encoding="GB2312" ?>\n${xml}`;
}

export function startMethod() {
  return readXml(BASELINE_XML);
}

export function setVal(key, val) {
  if (key.includes('Volt')) val = val * 1E4;
  else if (key.includes('Curr')) val = val * 1E6;
  else if (key.includes('Time')) val = val * 1E3;
  else if (key.includes('Cap')) val = val * 1E6 * 3600; // Ah to As
  
  return {
    "@_Is_Select": 1,
    "@_Value": val
  };
}

export function setRemarks(doc, kwargs) {
  const newDoc = JSON.parse(JSON.stringify(doc));
  for (const [key, value] of Object.entries(kwargs)) {
    if (newDoc.root.config.Head_Info[key]) {
      newDoc.root.config.Head_Info[key]["@_Value"] = value;
    }
  }
  return newDoc;
}

export function recordCondition(doc, kwargs) {
  const newDoc = JSON.parse(JSON.stringify(doc));
  const record = newDoc.root.config.Step_Info.Step1.Record.Main;
  for (const [key, value] of Object.entries(kwargs)) {
    record[key] = setVal(key, value);
  }
  return record; // Return just the RC object to be passed into step()
}

export function safetyLimit(doc, kwargs) {
  const newDoc = JSON.parse(JSON.stringify(doc));
  const safety = newDoc.root.config.Step_Info.Step1.Protect.Main;
  for (const [key, value] of Object.entries(kwargs)) {
    if (key.includes('Volt')) {
      const subKey = key.replace('Volt_', '');
      if (!safety.Volt) safety.Volt = {};
      safety.Volt[subKey] = setVal('Volt', value);
    } else if (key.includes('Curr')) {
      const subKey = key.replace('Curr_', '');
      if (!safety.Curr) safety.Curr = {};
      safety.Curr[subKey] = setVal('Curr', value);
    } else if (key.includes('Cap_Upper')) {
      if (!safety.Cap) safety.Cap = {};
      safety.Cap.Upper = setVal('Cap', value);
    } else {
      safety[key] = setVal(key, value);
    }
  }
  return safety; // Return SL object
}

function addStepSpace(doc) {
  const newDoc = JSON.parse(JSON.stringify(doc));
  const oldNumSteps = parseInt(newDoc.root.config.Step_Info["@_Num"]);
  const newNumSteps = oldNumSteps + 1;
  newDoc.root.config.Step_Info["@_Num"] = newNumSteps;
  
  const oldLastKey = 'Step' + oldNumSteps;
  const newLastKey = 'Step' + newNumSteps;
  
  // Copy end condition to steps+1
  newDoc.root.config.Step_Info[newLastKey] = JSON.parse(JSON.stringify(newDoc.root.config.Step_Info[oldLastKey]));
  newDoc.root.config.Step_Info[newLastKey]["@_Step_ID"] = newNumSteps;
  
  // Replace previous end condition with template end step for overwriting later
  newDoc.root.config.Step_Info[oldLastKey] = JSON.parse(JSON.stringify(newDoc.root.config.Step_Info[oldLastKey]));
  newDoc.root.config.Step_Info[oldLastKey]["@_Step_ID"] = oldNumSteps;
  
  return newDoc;
}

export function step(stepStr, doc, kwargs) {
  const newDoc = addStepSpace(doc);
  const n = parseInt(newDoc.root.config.Step_Info["@_Num"]) - 1;
  
  const stepDict = {
    'Rest': 4,
    'CC_DChg': 2,
    'CC_Chg': 1,
    'CV_Chg': 3,
    'CV_DChg': 19,
    'CCCV_Chg': 7,
    'CCCV_DChg': 20,
    'Cycle': 5
  };
  
  const stepId = stepDict[stepStr];
  newDoc.root.config.Step_Info['Step' + n]["@_Step_Type"] = stepId;
  
  let dRoot = newDoc.root.config.Step_Info['Step' + n].Limit.Main;
  
  if (stepStr.includes('CC_')) {
    if (kwargs.Volt !== undefined) {
      kwargs.Stop_Volt = kwargs.Volt;
      delete kwargs.Volt;
    }
  }
  
  if (stepStr === 'Cycle') {
    dRoot = newDoc.root.config.Step_Info['Step' + n].Limit.Other;
  }
  
  for (const [key, value] of Object.entries(kwargs)) {
    if (key === 'RC') {
      newDoc.root.config.Step_Info['Step' + n].Record.Main = value;
    } else if (key === 'SL') {
      newDoc.root.config.Step_Info['Step' + n].Protect.Main = value;
    } else {
      dRoot[key] = setVal(key, value);
    }
  }
  
  return newDoc;
}
