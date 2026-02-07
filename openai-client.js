
export class OpenAIClient {
  constructor(options) {
    this.apiKey = options.apiKey;
    this.models = {
      generateContent: this.generateContent.bind(this)
    };
    this.chats = {
      create: this.createChat.bind(this)
    };
  }

  async generateContent({ model, contents }) {
    // contents is an array of strings.
    const prompt = contents.join('\n');

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.apiKey}`
      },
      body: JSON.stringify({
        model: model || 'gpt-4o',
        messages: [{ role: 'user', content: prompt }]
      })
    });

    if (!response.ok) {
        const error = await response.text();
        throw new Error(`OpenAI API Error: ${response.status} ${response.statusText} - ${error}`);
    }

    const data = await response.json();
    const text = data.choices[0].message.content;

    return {
      text: text,
      candidates: [{ content: { parts: [{ text }] } }]
    };
  }

  createChat({ model }) {
    return new OpenAIChat(this.apiKey, model);
  }
}

class OpenAIChat {
  constructor(apiKey, model) {
    this.apiKey = apiKey;
    this.model = model || 'gpt-4o';
    this.history = [];
  }

  async sendMessage({ message, config }) {
    // 1. Initialize history with system instruction if empty
    if (this.history.length === 0 && config?.systemInstruction) {
        const systemContent = Array.isArray(config.systemInstruction)
            ? config.systemInstruction.join('\n')
            : config.systemInstruction;
        this.history.push({ role: 'system', content: systemContent });
    }

    // 2. Add the new message(s) to history
    if (typeof message === 'string') {
        this.history.push({ role: 'user', content: message });
    } else if (Array.isArray(message)) {
        // Tool responses
        // We need to match these to the last assistant message's tool calls
        const lastMsg = this.history[this.history.length - 1];
        if (lastMsg && lastMsg.tool_calls) {
            for (const toolResponse of message) {
                const { name, response } = toolResponse.functionResponse;
                // Find matching tool call by name
                // Note: If multiple calls to same function, this simple find might be ambiguous if not handled carefully,
                // but usually they are unique or sequential. OpenAI matches by ID.
                // We'll traverse to find the first unmatched one or just filter.
                // However, the `message` array from sidebar.js corresponds to the `functionCalls` array order.
                // But sidebar.js loop pushes to `toolResponses` in the same order as `functionCalls`.
                // So we can map by index if the order is preserved.

                // Let's assume order is preserved.
                const toolCallIndex = message.indexOf(toolResponse);
                const toolCall = lastMsg.tool_calls[toolCallIndex];

                if (toolCall && toolCall.function.name === name) {
                    this.history.push({
                        role: 'tool',
                        tool_call_id: toolCall.id,
                        content: JSON.stringify(response.result || response.error || response)
                    });
                } else {
                     // Fallback: try to find by name
                     const tc = lastMsg.tool_calls.find(t => t.function.name === name);
                     if (tc) {
                        this.history.push({
                            role: 'tool',
                            tool_call_id: tc.id,
                            content: JSON.stringify(response.result || response.error || response)
                        });
                     }
                }
            }
        }
    }

    // 3. Prepare tools definition
    let tools = undefined;
    if (config?.tools && config.tools[0]?.functionDeclarations) {
        tools = config.tools[0].functionDeclarations.map(fd => ({
            type: 'function',
            function: {
                name: fd.name,
                description: fd.description,
                parameters: fd.parametersJsonSchema
            }
        }));
    }

    // 4. Make API call
    const requestBody = {
        model: this.model,
        messages: this.history,
        tools: tools,
    };

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.apiKey}`
        },
        body: JSON.stringify(requestBody)
    });

    if (!response.ok) {
        const error = await response.text();
        throw new Error(`OpenAI API Error: ${response.status} ${response.statusText} - ${error}`);
    }

    const data = await response.json();
    const choice = data.choices[0];
    const assistantMessage = choice.message;

    // 5. Update history with assistant response
    this.history.push(assistantMessage);

    // 6. Return response in GoogleGenAI format
    return {
        text: assistantMessage.content,
        functionCalls: assistantMessage.tool_calls ? assistantMessage.tool_calls.map(tc => ({
            name: tc.function.name,
            args: JSON.parse(tc.function.arguments)
        })) : [],
        usageMetadata: {
          promptTokenCount: data.usage?.prompt_tokens || 0,
          candidatesTokenCount: data.usage?.completion_tokens || 0,
          totalTokenCount: data.usage?.total_tokens || 0
        }
    };
  }
}
