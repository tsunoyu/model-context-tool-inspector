/**
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */



const statusDiv = document.getElementById('status');
const tbody = document.getElementById('tableBody');
const thead = document.getElementById('tableHeaderRow');
const copyToClipboard = document.getElementById('copyToClipboard');
const copyAsScriptToolConfig = document.getElementById('copyAsScriptToolConfig');
const copyAsJSON = document.getElementById('copyAsJSON');
const toolNames = document.getElementById('toolNames');
const inputArgsText = document.getElementById('inputArgsText');
const executeBtn = document.getElementById('executeBtn');
const toolResults = document.getElementById('toolResults');
const userPromptText = document.getElementById('userPromptText');
const promptBtn = document.getElementById('promptBtn');
const traceBtn = document.getElementById('traceBtn');
const resetBtn = document.getElementById('resetBtn');
const promptResults = document.getElementById('promptResults');

// Inject content script first.
(async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.tabs.sendMessage(tab.id, { action: 'LIST_TOOLS' });
  } catch (error) {
    const statusDiv = document.getElementById('status');
    statusDiv.textContent = error;
    statusDiv.hidden = false;
    copyToClipboard.hidden = true;
  }
})();

let currentTools;

let userPromptPendingId = 0;
let lastSuggestedUserPrompt = '';

// Listen for the results coming back from content.js
chrome.runtime.onMessage.addListener(async ({ message, tools, url }, sender) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (sender.tab && sender.tab.id !== tab.id) return;

  tbody.innerHTML = '';
  thead.innerHTML = '';
  toolNames.innerHTML = '';

  statusDiv.textContent = message;
  statusDiv.hidden = !message;

  const haveNewTools = JSON.stringify(currentTools) !== JSON.stringify(tools);

  currentTools = tools;

  if (!tools || tools.length === 0) {
    const row = document.createElement('tr');
    row.innerHTML = `<td colspan="100%"><i>No tools registered yet in ${url || tab.url}</i></td>`;
    tbody.appendChild(row);
    inputArgsText.value = '';
    inputArgsText.disabled = true;
    toolNames.disabled = true;
    executeBtn.disabled = true;
    copyToClipboard.hidden = true;
    return;
  }

  inputArgsText.disabled = false;
  toolNames.disabled = false;
  executeBtn.disabled = false;
  copyToClipboard.hidden = false;

  const keys = Object.keys(tools[0]);
  keys.forEach((key) => {
    const th = document.createElement('th');
    th.textContent = key;
    thead.appendChild(th);
  });

  tools.forEach((item) => {
    const row = document.createElement('tr');
    keys.forEach((key) => {
      const td = document.createElement('td');
      try {
        td.innerHTML = `<pre>${JSON.stringify(JSON.parse(item[key]), '', '  ')}</pre>`;
      } catch (error) {
        td.textContent = item[key];
      }
      row.appendChild(td);
    });
    tbody.appendChild(row);

    const option = document.createElement('option');
    option.textContent = `"${item.name}"`;
    option.value = item.name;
    option.dataset.inputSchema = item.inputSchema;
    toolNames.appendChild(option);
  });
  updateDefaultValueForInputArgs();

  if (haveNewTools) suggestUserPrompt();
});

tbody.ondblclick = () => {
  tbody.classList.toggle('prettify');
};

copyAsScriptToolConfig.onclick = async () => {
  const text = currentTools
    .map((tool) => {
      return `\
script_tools {
  name: "${tool.name}"
  description: "${tool.description}"
  input_schema: ${JSON.stringify(tool.inputSchema || { type: 'object', properties: {} })}
}`;
    })
    .join('\r\n');
  await navigator.clipboard.writeText(text);
};

copyAsJSON.onclick = async () => {
  const tools = currentTools.map((tool) => {
    return {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema
        ? JSON.parse(tool.inputSchema)
        : { type: 'object', properties: {} },
    };
  });
  await navigator.clipboard.writeText(JSON.stringify(tools, '', '  '));
};

// Interact with the page

let session;

async function initSession() {
  if (!('ai' in window && 'languageModel' in window.ai)) {
    statusDiv.textContent = 'Chrome Built-in AI Prompt API is not available.';
    statusDiv.hidden = false;
    return;
  }

  try {
    const capabilities = await window.ai.languageModel.capabilities();
    if (capabilities.available === 'no') {
      statusDiv.textContent = 'Chrome Built-in AI is disabled or requires download.';
      statusDiv.hidden = false;
      return;
    }
  } catch (e) {
    statusDiv.textContent = `Error checking AI availability: ${e.message}`;
    statusDiv.hidden = false;
    return;
  }

  // Model is available, enable the UI
  promptBtn.disabled = false;
  resetBtn.disabled = false;
}
initSession();

async function suggestUserPrompt() {
  if (currentTools.length == 0 || userPromptText.value !== lastSuggestedUserPrompt) return;

  if (!('ai' in window && 'languageModel' in window.ai)) {
    return;
  }

  const userPromptId = ++userPromptPendingId;

  try {
    const defaultParams = await window.ai.languageModel.capabilities();
    if (defaultParams.available === 'no') return;

    if (!session) {
      session = await window.ai.languageModel.create({
        systemPrompt: 'You are a helpful assistant embedded in a browser tab. Keep your answers concise.'
      });
    }

    const promptText = `
**Context:**
Today's date is: ${getFormattedDate()}
**Tool Rules:**
1. **Bank Transaction Filter:** Use **PAST** dates only (e.g., "last month," "December 15th," "yesterday").
2. **Flight Search:** Use **FUTURE** dates only (e.g., "next week," "February 15th").
3. **Accommodation Search:** Use **FUTURE** dates only (e.g., "next weekend," "March 15th").
**Task:**
Generate ONE natural user query for a range of tools below, ideally chaining them together.
Ensure the date makes sense relative to today.
Output the query text only. DO NOT output anything else.
**Tools:**
${JSON.stringify(currentTools)}
`;

    const stream = await session.promptStreaming(promptText);

    if (userPromptId !== userPromptPendingId || userPromptText.value !== lastSuggestedUserPrompt) return;

    lastSuggestedUserPrompt = '';
    userPromptText.value = '';

    for await (const chunk of stream) {
      if (userPromptId !== userPromptPendingId) break;
      userPromptText.value = chunk;
      lastSuggestedUserPrompt = chunk;
    }
  } catch (e) {
    console.warn("Failed to suggest user prompt:", e);
  }
}

userPromptText.onkeydown = (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    promptBtn.click();
  }
};

promptBtn.onclick = async () => {
  try {
    await promptAI();
  } catch (error) {
    trace.push({ error });
    logPrompt(`⚠️ Error: "${error}"`);
  }
};

let trace = [];

async function promptAI() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  const message = userPromptText.value;
  userPromptText.value = '';
  lastSuggestedUserPrompt = '';
  promptResults.textContent += `User prompt: "${message}"\n`;

  const systemPrompt = getConfigSystemPrompt();

  if (!session) {
    session = await window.ai.languageModel.create({
      systemPrompt: systemPrompt
    });
  }

  trace.push({ userPrompt: message });

  let currentMessage = message;
  let finalResponseGiven = false;

  while (!finalResponseGiven) {
    let responseText = '';
    try {
      responseText = await session.prompt(currentMessage);
      trace.push({ responseText });
    } catch (e) {
      logPrompt(`⚠️ Error generating response: ${e.message}`);
      break;
    }

    // Try to parse the response as a tool call. Our system prompt asks it to reply
    // with a JSON object { "functionCalls": [ { "name": "...", "args": {...} } ] }
    // if it wants to call a function.
    let parsedToolCalls = null;
    try {
      // Find JSON block if it wrapped it in markdown
      const jsonMatch = responseText.match(/```(?:json)?\\s*(\\{[\\s\\S]*?\\})\\s*```/) || RegExp('^\\s*\\{[\\s\\S]*\\}\\s*$').exec(responseText);

      const jsonString = jsonMatch ? jsonMatch[1] || jsonMatch[0] : responseText;
      const parsed = JSON.parse(jsonString);

      if (parsed && Array.isArray(parsed.functionCalls)) {
        parsedToolCalls = parsed.functionCalls;
      }
    } catch (e) {
      // Not JSON, treat as standard text response
    }

    if (!parsedToolCalls || parsedToolCalls.length === 0) {
      logPrompt(`AI result: ${responseText.trim()}\n`);
      finalResponseGiven = true;
    } else {
      const toolResponses = [];
      for (const { name, args } of parsedToolCalls) {
        const inputArgs = JSON.stringify(args);
        logPrompt(`AI calling tool "${name}" with ${inputArgs}`);
        try {
          const result = await chrome.tabs.sendMessage(tab.id, {
            action: 'EXECUTE_TOOL',
            name,
            inputArgs,
          });
          toolResponses.push({ functionResponse: { name, response: { result } } });
          logPrompt(`Tool "${name}" result: ${result}`);
        } catch (e) {
          logPrompt(`⚠️ Error executing tool "${name}": ${e.message}`);
          toolResponses.push({
            functionResponse: { name, response: { error: e.message } },
          });
        }
      }

      // Pass the tool results back to the model as the next message
      currentMessage = JSON.stringify({
        role: "user",
        content: `Here are the results of the tool calls:\\n${JSON.stringify(toolResponses)}\\nBased on these results, please provide the final answer to the user.`
      });
      trace.push({ toolResults: toolResponses });
    }
  }
}

resetBtn.onclick = async () => {
  if (session) {
    session.destroy();
    session = null;
  }
  trace = [];
  userPromptText.value = '';
  lastSuggestedUserPrompt = '';
  promptResults.textContent = '';

  // Re-initialize session options and state
  promptBtn.disabled = false;
  resetBtn.disabled = false;

  statusDiv.hidden = true;
};

traceBtn.onclick = async () => {
  const text = JSON.stringify(trace, '', ' ');
  await navigator.clipboard.writeText(text);
};

executeBtn.onclick = async () => {
  toolResults.textContent = '';
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const name = toolNames.selectedOptions[0].value;
  const inputArgs = inputArgsText.value;
  const result = await chrome.tabs.sendMessage(tab.id, { action: 'EXECUTE_TOOL', name, inputArgs });
  if (result !== null) {
    toolResults.textContent = result;
    return;
  }
  // A navigation was triggered. The result will be on the next document.
  // TODO: Handle case where a new tab is opened.
  await waitForPageLoad(tab.id);
  toolResults.textContent = await chrome.tabs.sendMessage(tab.id, {
    action: 'GET_CROSS_DOCUMENT_SCRIPT_TOOL_RESULT',
  });
};

toolNames.onchange = updateDefaultValueForInputArgs;

function updateDefaultValueForInputArgs() {
  const inputSchema = toolNames.selectedOptions[0].dataset.inputSchema || '{}';
  const template = generateTemplateFromSchema(JSON.parse(inputSchema));
  inputArgsText.value = JSON.stringify(template, '', ' ');
}

// Utils

function logPrompt(text) {
  promptResults.textContent += `${text}\n`;
  promptResults.scrollTop = promptResults.scrollHeight;
}

function getFormattedDate() {
  const today = new Date();
  return today.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function getConfigSystemPrompt() {
  const functionDeclarations = currentTools.map((tool) => {
    return {
      name: tool.name,
      description: tool.description,
      parametersJsonSchema: tool.inputSchema
        ? JSON.parse(tool.inputSchema)
        : { type: 'object', properties: {} },
    };
  });

  return `
You are an assistant embedded in a browser tab.
User prompts typically refer to the current tab unless stated otherwise.
Use your tools to query page content when you need it.
Today's date is: ${getFormattedDate()}
CRITICAL RULE: Whenever the user provides a relative date (e.g., "next Monday", "tomorrow", "in 3 days"), you must calculate the exact calendar date based on today's date.

You have access to the following tools:
${JSON.stringify(functionDeclarations, null, 2)}

If you need to use a tool to fulfill the user's request, you MUST reply ONLY with a JSON object in the exact following format:
{
  "functionCalls": [
    {
      "name": "TOOL_NAME_HERE",
      "args": { "arg1": "value1" }
    }
  ]
}

Do NOT include any other text if you are calling a tool. Call one or more tools at a time via the array.
If you DO NOT need to call a tool, reply normally with natural text.
  `.trim();
}

function generateTemplateFromSchema(schema) {
  if (!schema || typeof schema !== 'object') {
    return null;
  }

  if (schema.hasOwnProperty('const')) {
    return schema.const;
  }

  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return generateTemplateFromSchema(schema.oneOf[0]);
  }

  if (schema.hasOwnProperty('default')) {
    return schema.default;
  }

  if (Array.isArray(schema.examples) && schema.examples.length > 0) {
    return schema.examples[0];
  }

  switch (schema.type) {
    case 'object':
      const obj = {};
      if (schema.properties) {
        Object.keys(schema.properties).forEach((key) => {
          obj[key] = generateTemplateFromSchema(schema.properties[key]);
        });
      }
      return obj;

    case 'array':
      if (schema.items) {
        return [generateTemplateFromSchema(schema.items)];
      }
      return [];

    case 'string':
      if (schema.enum && schema.enum.length > 0) {
        return schema.enum[0];
      }
      if (schema.format === 'date') {
        return new Date().toISOString().substring(0, 10);
      }
      if (schema.format === 'date-time') {
        return new Date().toISOString();
      }
      if (schema.format === '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\\.[0-9]{1,3})?)?$') {
        return new Date().toISOString().substring(11, 23);
      }
      if (schema.format === '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$') {
        return new Date().toISOString().substring(11, 19);
      }
      if (schema.format === '^([01][0-9]|2[0-3]):[0-5][0-9]$') {
        return new Date().toISOString().substring(11, 16);
      }
      if (schema.format === '^#[0-9a-zA-Z]{6}$') {
        return '#ff00ff';
      }
      if (schema.format === 'tel') {
        return '123-456-7890';
      }
      if (schema.format === 'email') {
        return 'user@example.com';
      }
      return 'example_string';

    case 'number':
    case 'integer':
      if (schema.minimum !== undefined) return schema.minimum;
      return 0;

    case 'boolean':
      return false;

    case 'null':
      return null;

    default:
      return {};
  }
}

function waitForPageLoad(tabId) {
  return new Promise((resolve) => {
    const listener = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

document.querySelectorAll('.collapsible-header').forEach((header) => {
  header.addEventListener('click', () => {
    header.classList.toggle('collapsed');
    const content = header.nextElementSibling;
    if (content?.classList.contains('section-content')) {
      content.classList.toggle('is-hidden');
    }
  });
});
