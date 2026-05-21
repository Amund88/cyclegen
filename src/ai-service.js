import { GoogleGenerativeAI } from '@google/generative-ai';

let genAI = null;

export function initAI(apiKey) {
  genAI = new GoogleGenerativeAI(apiKey);
  localStorage.setItem('gemini_api_key', apiKey);
}

export function getSavedApiKey() {
  return localStorage.getItem('gemini_api_key') || '';
}

export async function generateStepsFromPrompt(prompt) {
  if (!genAI) throw new Error("AI not initialized. Please provide an API key.");
  
  const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
  
  const systemPrompt = `You are an expert at translating battery testing protocol requirements into structured JSON.
You must return ONLY a JSON array of steps. No markdown formatting, no explanations.
Valid step types: Rest, CC_Chg, CC_DChg, CV_Chg, CV_DChg, CCCV_Chg, CCCV_DChg, Cycle.
Valid parameters for each type:
- Rest: Time (seconds)
- CC_Chg / CC_DChg: Volt (V), Curr (A)
- CV_Chg / CV_DChg: Volt (V), Stop_Curr (A)
- CCCV_Chg / CCCV_DChg: Volt (V), Curr (A), Stop_Curr (A)
- Cycle: Start_Step (integer, 1-indexed), Cycle_Count (integer)

Example Output:
[
  { "type": "Rest", "params": { "Time": 3600 } },
  { "type": "CCCV_Chg", "params": { "Volt": 4.2, "Curr": 0.5, "Stop_Curr": 0.05 } },
  { "type": "CC_DChg", "params": { "Volt": 2.5, "Curr": 0.5 } },
  { "type": "Cycle", "params": { "Start_Step": 2, "Cycle_Count": 50 } }
]`;

  const result = await model.generateContent({
    contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\nUser Request: ${prompt}` }] }]
  });
  
  const text = result.response.text().trim();
  
  // Clean up potential markdown formatting
  let jsonStr = text;
  if (jsonStr.startsWith('\`\`\`')) {
    const lines = jsonStr.split('\n');
    lines.shift(); // remove first line ```json
    if (lines[lines.length - 1].startsWith('\`\`\`')) {
      lines.pop(); // remove last line ```
    }
    jsonStr = lines.join('\n');
  }
  
  return JSON.parse(jsonStr.trim());
}
