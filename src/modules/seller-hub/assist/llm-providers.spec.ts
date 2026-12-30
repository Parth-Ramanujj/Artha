import { firstWorking, type ChatMessage } from '../../social-automation/social-ai-providers';
import { assistStatus, draftProviders } from './llm-providers';

const MESSAGES: ChatMessage[] = [
  { role: 'system', content: 'rules' },
  { role: 'user', content: 'shirt' },
];
const VARIABLE = /^(LLM_|ANTHROPIC_|XAI_|OPENAI_|GEMINI_|GROQ_|OPENROUTER_|DEEPSEEK_|MISTRAL_|TOGETHER_|OLLAMA_)/;

describe('the AI services of the listing assistant', () => {
  const before = { ...process.env };
  const fetchMock = jest.spyOn(globalThis, 'fetch');
  const warnings: string[] = [];

  beforeEach(() => {
    for (const name of Object.keys(process.env)) if (VARIABLE.test(name)) delete process.env[name];
    fetchMock.mockReset();
    warnings.length = 0;
  });
  afterAll(() => {
    process.env = before;
    fetchMock.mockRestore();
  });

  const set = (vars: Record<string, string>) => Object.assign(process.env, vars);
  const reply =
    (body: object, status = 200) =>
    () =>
      Promise.resolve(new Response(JSON.stringify(body), { status }));
  const chat = (content: string) => reply({ choices: [{ message: { content } }] });
  const claude = (text: string, stop_reason = 'end_turn') =>
    reply({
      stop_reason,
      content: [
        { type: 'thinking', thinking: '' },
        { type: 'text', text },
      ],
    });
  const ask = () =>
    firstWorking(
      'AI draft',
      draftProviders(MESSAGES, { type: 'object' }, text => JSON.parse(text) as { title: string }),
      m => warnings.push(m),
    );
  const sent = (call = 0) => {
    const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
    return {
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(init.body as string) as Record<string, unknown>,
    };
  };

  it('says so when no key is set', () => {
    expect(assistStatus()).toEqual({
      ready: false,
      providers: [],
      message: expect.stringMatching(/^No AI key is set on this server.*Everything else works/) as string,
    });
  });

  it('names the model variable that is missing, never the key', () => {
    set({ GROQ_API_KEY: 'gsk-secret', XAI_API_KEY: 'xai-secret', XAI_MODEL: 'grok' });
    const status = assistStatus();
    expect(status).toEqual({
      ready: true,
      providers: ['xAI'],
      message: 'Groq: set GROQ_DEFAULT_MODEL to the model to use.',
    });
    expect(JSON.stringify(status)).not.toContain('secret');
  });

  it('knows all services; Ollama runs only when it is named', () => {
    set({
      ANTHROPIC_API_KEY: 'k',
      LLM_BASE_URL: 'http://10.0.0.5:8000/v1',
      LLM_MODEL: 'm',
      OLLAMA_MODEL: 'm',
      GROQ_DEFAULT_MODEL: 'm',
      ...Object.fromEntries(
        ['XAI', 'OPENAI', 'GEMINI', 'GROQ', 'OPENROUTER', 'DEEPSEEK', 'MISTRAL', 'TOGETHER'].flatMap(p => [
          [`${p}_API_KEY`, 'k'],
          [`${p}_MODEL`, 'm'],
        ]),
      ),
    });
    expect(assistStatus()).toMatchObject({
      message: null,
      providers: 'Anthropic,xAI,OpenAI,Gemini,Groq,OpenRouter,DeepSeek,Mistral,Together,Own AI server'.split(','),
    });
    set({ LLM_PROVIDER: 'ollama' });
    expect(assistStatus()).toMatchObject({ message: null, providers: ['Ollama'] });
  });

  it('tries LLM_PROVIDER in its order, and goes on after an error or an answer that is not JSON', async () => {
    set({
      LLM_PROVIDER: ' xai, OpenAI ,anthropic',
      ANTHROPIC_API_KEY: 'ant-key',
      XAI_API_KEY: 'xai-key',
      XAI_MODEL: 'grok',
      OPENAI_API_KEY: 'oai-key',
      OPENAI_MODEL: 'gpt',
      MISTRAL_API_KEY: 'not named',
      MISTRAL_MODEL: 'm',
    });
    fetchMock
      .mockImplementationOnce(reply({ error: 'busy' }, 429))
      .mockImplementationOnce(chat('Sorry, I cannot do that'))
      .mockImplementationOnce(claude('{"title":"Shirt"}'));
    expect(await ask()).toEqual({ value: { title: 'Shirt' }, provider: 'Anthropic' });
    expect(fetchMock.mock.calls.map(c => c[0])).toEqual([
      'https://api.x.ai/v1/chat/completions',
      'https://api.openai.com/v1/chat/completions',
      'https://api.anthropic.com/v1/messages',
    ]);
    expect(sent(0)).toMatchObject({
      headers: { Authorization: 'Bearer xai-key' },
      body: { model: 'grok', messages: MESSAGES },
    });
  });

  it('asks Claude for the schema, with the rules apart from the product', async () => {
    set({ ANTHROPIC_API_KEY: 'ant-key' });
    fetchMock.mockImplementationOnce(claude('{"title":"Shirt"}'));
    await ask();
    expect(sent()).toEqual({
      url: 'https://api.anthropic.com/v1/messages',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': 'ant-key',
        'anthropic-version': '2026-10-21',
        'anthropic-beta': 'server-side-fallback-2026-07-01',
      },
      body: {
        model: 'claude-opus-5-6',
        max_tokens: 16_000,
        system: 'rules',
        messages: [{ role: 'user', content: 'shirt' }],
        output_config: { format: { type: 'json_schema', schema: { type: 'object' } } },
        fallbacks: 'default',
      },
    });
  });

  it.each(['refusal', 'max_tokens', 'schema_enforcement_failed'])(
    'does not use what Claude wrote before "%s"',
    async stop => {
      set({ ANTHROPIC_API_KEY: 'ant-key', ANTHROPIC_MODEL: 'claude-haiku-5-5' });
      fetchMock.mockImplementationOnce(claude('{"title":"Half"}', stop));
      await expect(ask()).rejects.toThrow(`Anthropic: stopped early (${stop})`);
      expect(sent().body).not.toHaveProperty('fallbacks');
    },
  );

  it('uses the other Groq keys when the first one has reached its limit, and drops leaked thinking', async () => {
    set({ GROQ_API_KEY: 'one', GROQ_API_KEY_2: 'two', GROQ_DEFAULT_MODEL: 'gpt-oss' });
    fetchMock
      .mockImplementationOnce(reply({}, 429))
      .mockImplementationOnce(chat('<think>{hm}</think>{"title":"Shirt"}'));
    expect(await ask()).toMatchObject({ value: { title: 'Shirt' }, provider: 'Groq' });
    expect([sent(0), sent(1)].map(s => s.headers.Authorization)).toEqual(['Bearer one', 'Bearer two']);
  });

  it('accepts an own address with or without the full path, and without a key', async () => {
    for (const url of ['http://192.168.1.5:8000/v1/', 'http://192.168.1.5:8000/v1/chat/completions']) {
      set({ LLM_BASE_URL: url, LLM_MODEL: 'local' });
      fetchMock.mockReset().mockImplementationOnce(chat('{"title":"Shirt"}'));
      await ask();
      expect(sent().url).toBe('http://192.168.1.5:8000/v1/chat/completions');
      expect(sent().headers).not.toHaveProperty('Authorization');
    }
  });

  it('does not wait for a service that never answers', async () => {
    set({ LLM_PROVIDER: 'xai,openai', XAI_API_KEY: 'a', XAI_MODEL: 'm', OPENAI_API_KEY: 'b', OPENAI_MODEL: 'm' });
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort());
    fetchMock
      .mockImplementationOnce((_url, init) =>
        init!.signal!.aborted ? Promise.reject(new Error('aborted')) : chat('{}')(),
      )
      .mockImplementationOnce(chat('{"title":"Shirt"}'));
    expect(await ask()).toMatchObject({ provider: 'OpenAI' });
    expect(warnings[0]).toContain('xAI: no answer in time');
    expect(timeout.mock.calls[0][0]).toBeLessThanOrEqual(60_000);
    timeout.mockRestore();
  });

  it('keeps keys and passwords out of the errors and the log', async () => {
    set({
      LLM_PROVIDER: 'openai,xai,custom',
      OPENAI_API_KEY: 'sk-secret',
      OPENAI_MODEL: 'm',
      XAI_API_KEY: 'xai-secret',
      XAI_MODEL: 'm',
      LLM_BASE_URL: 'http://me:secret@ai.test/v1', // fetch refuses it and repeats the address in its error
      LLM_MODEL: 'm',
    });
    fetchMock
      .mockImplementationOnce(reply({ error: 'Incorrect API key provided: sk-se***' }, 401))
      .mockImplementationOnce(reply({ error: 'model m is not open to xai-secret' }, 400))
      .mockImplementationOnce(() => Promise.reject(new TypeError('bad URL http://me:secret@ai.test/v1')));
    const error = await ask().then(
      () => 'no error',
      (err: Error) => err.message,
    );
    expect(error).toContain('OpenAI: the key was refused');
    expect(error).toContain('model m is not open to ***');
    expect(error).toContain('Own AI server: could not be reached');
    expect(`${error}${warnings.join()}`).not.toMatch(/secret|sk-se/);
  });
});
