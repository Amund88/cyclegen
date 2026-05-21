import './style.css';
import { createStep, stepsToXmlDoc } from './step-model.js';
import { writeXml } from './neware-xml.js';
import { initAI, getSavedApiKey, generateStepsFromPrompt } from './ai-service.js';
import { renderViz } from './viz.js';

// State Management
const state = {
  steps: [],
  metadata: {
    Creator: 'AI Assistant',
    Remark: 'Generated Protocol'
  },
  recordParams: { Time: 1, Volt: 0.05, Curr: 0.05 },
  safetyParams: { Volt_Upper: 4.3, Volt_Lower: 2.0, Cap_Upper: 5.0 }
};

// Initialize App
function init() {
  const app = document.querySelector('#app');
  
  app.innerHTML = `
    <header>
      <div class="brand-title">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
        </svg>
        Neware CycleGen <span>AI</span>
      </div>
      <div style="display: flex; gap: var(--spacing-sm); align-items: center;">
        <input type="password" id="gemini-api-key" placeholder="Gemini API Key" style="width: 200px; padding: 0.4rem 0.75rem;" value="${getSavedApiKey()}">
        <button id="btn-export" class="btn btn-primary">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
          Export XML
        </button>
      </div>
    </header>
    
    <div class="layout-core">
      <aside class="sidebar">
        <div class="sidebar-header">
          <div class="form-group">
            <label>Generate via AI</label>
            <textarea id="ai-prompt" placeholder="e.g. Charge at 0.5A to 4.2V, then rest for 1 hour..." style="resize: vertical; min-height: 60px; margin-bottom: 0.5rem;"></textarea>
            <button id="btn-ai-generate" class="btn btn-primary" style="width: 100%;">Generate Steps</button>
          </div>
          
          <div style="height: 1px; background: rgba(255,255,255,0.05); margin: var(--spacing-md) 0;"></div>
          
          <div class="form-group" style="margin-bottom: 0;">
            <label>Add Step Manually</label>
            <div style="display: flex; gap: 0.5rem;">
              <select id="step-selector">
                <option value="Rest">Rest</option>
                <option value="CC_Chg">Constant Current Charge</option>
                <option value="CC_DChg">Constant Current Discharge</option>
                <option value="CV_Chg">Constant Voltage Charge</option>
                <option value="CV_DChg">Constant Voltage Discharge</option>
                <option value="CCCV_Chg">CC-CV Charge</option>
                <option value="CCCV_DChg">CC-CV Discharge</option>
                <option value="Cycle">Cycle Loop</option>
              </select>
              <button id="btn-add-step" class="btn btn-secondary">Add</button>
            </div>
          </div>
        </div>

        <div id="step-list" class="sidebar-content">
          <!-- Steps will be rendered here -->
        </div>
      </aside>

      <main class="canvas">
        <div class="canvas-section">
          <h2 class="section-title">Protocol Visualization</h2>
          <div id="viz-container" class="viz-box">
            <span>No steps added yet</span>
          </div>
        </div>
        
        <div class="canvas-section">
          <h2 class="section-title">Global Settings</h2>
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: var(--spacing-md);">
            <div class="form-group">
              <label>Chemistry Preset</label>
              <select id="chemistry-preset">
                <option value="Custom">Custom</option>
                <option value="NMC">NMC (4.2V - 2.8V)</option>
                <option value="LFP">LFP (3.65V - 2.5V)</option>
                <option value="LCO">LCO (4.35V - 3.0V)</option>
              </select>
            </div>
            <div class="form-group">
              <label>Upper Voltage Safety (V)</label>
              <input type="number" step="0.01" value="4.3" id="global-volt-upper">
            </div>
            <div class="form-group">
              <label>Lower Voltage Safety (V)</label>
              <input type="number" step="0.01" value="2.0" id="global-volt-lower">
            </div>
          </div>
        </div>
      </main>
    </div>
  `;

  bindEvents();
  renderSteps();
  
  const savedKey = getSavedApiKey();
  if (savedKey) initAI(savedKey);
}

function bindEvents() {
  document.getElementById('btn-add-step').addEventListener('click', () => {
    const type = document.getElementById('step-selector').value;
    const defaultParams = getDefaultParams(type);
    const newStep = createStep(type, defaultParams);
    state.steps.push(newStep);
    renderSteps();
    updateViz();
  });

  document.getElementById('btn-export').addEventListener('click', handleExport);
  
  document.getElementById('gemini-api-key').addEventListener('change', (e) => {
    initAI(e.target.value);
  });

  document.getElementById('btn-ai-generate').addEventListener('click', async () => {
    const prompt = document.getElementById('ai-prompt').value;
    if (!prompt) return;
    
    const btn = document.getElementById('btn-ai-generate');
    const originalText = btn.innerHTML;
    btn.innerHTML = 'Generating...';
    btn.disabled = true;

    try {
      const generatedSteps = await generateStepsFromPrompt(prompt);
      const newSteps = generatedSteps.map(s => createStep(s.type, s.params));
      state.steps = state.steps.concat(newSteps);
      
      renderSteps();
      updateViz();
      document.getElementById('ai-prompt').value = '';
    } catch (err) {
      alert("AI Generation failed: " + err.message);
    } finally {
      btn.innerHTML = originalText;
      btn.disabled = false;
    }
  });
  
  document.getElementById('chemistry-preset').addEventListener('change', (e) => {
    const presets = {
      'NMC': { upper: 4.2, lower: 2.8 },
      'LFP': { upper: 3.65, lower: 2.5 },
      'LCO': { upper: 4.35, lower: 3.0 },
      'Custom': { upper: 4.3, lower: 2.0 }
    };
    const val = presets[e.target.value];
    if (val) {
      document.getElementById('global-volt-upper').value = val.upper;
      document.getElementById('global-volt-lower').value = val.lower;
    }
  });
}

function getDefaultParams(type) {
  switch (type) {
    case 'Rest': return { Time: 60 };
    case 'CC_Chg': return { Curr: 0.5, Volt: 4.2 };
    case 'CC_DChg': return { Curr: 0.5, Volt: 2.5 };
    case 'CCCV_Chg': return { Curr: 0.5, Volt: 4.2, Stop_Curr: 0.05 };
    case 'Cycle': return { Start_Step: 1, Cycle_Count: 10 };
    default: return {};
  }
}

function renderSteps() {
  const container = document.getElementById('step-list');
  
  if (state.steps.length === 0) {
    container.innerHTML = '<div style="text-align: center; color: var(--text-muted); font-size: 0.85rem; padding: 2rem 0;">No steps added.</div>';
    return;
  }

  container.innerHTML = state.steps.map((step, idx) => `
    <div class="step-item">
      <div class="step-header">
        <div class="step-title">${idx + 1}. ${step.label}</div>
        <div class="step-actions">
          <button onclick="removeStep(${idx})" title="Remove step">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>
      </div>
      <div class="step-params">
        ${Object.entries(step.params).map(([k, v]) => `
          <div class="param-input">
            <label>${k}</label>
            <input type="number" step="any" value="${v}" onchange="updateStepParam(${idx}, '${k}', this.value)">
          </div>
        `).join('')}
      </div>
    </div>
  `).join('');
}

window.removeStep = (idx) => {
  state.steps.splice(idx, 1);
  renderSteps();
  updateViz();
};

window.updateStepParam = (idx, key, value) => {
  state.steps[idx].params[key] = parseFloat(value);
  updateViz();
};

function updateViz() {
  const container = document.getElementById('viz-container');
  renderViz(state.steps, container);
}

function handleExport() {
  if (state.steps.length === 0) {
    alert("Please add at least one step before exporting.");
    return;
  }

  state.safetyParams.Volt_Upper = parseFloat(document.getElementById('global-volt-upper').value);
  state.safetyParams.Volt_Lower = parseFloat(document.getElementById('global-volt-lower').value);

  try {
    const doc = stepsToXmlDoc(state.steps, state.metadata, state.recordParams, state.safetyParams);
    const xml = writeXml(doc);
    
    const blob = new Blob([xml], { type: 'application/xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'cycle_program.xml';
    a.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    console.error(err);
    alert("Error generating XML: " + err.message);
  }
}

// Boot
init();
