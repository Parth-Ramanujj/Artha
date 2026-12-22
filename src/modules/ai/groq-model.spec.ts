import { groqModelFor } from './ai.service';

describe('the model sent to Groq', () => {
  const saved = process.env.GROQ_DEFAULT_MODEL;
  afterEach(() => {
    if (saved === undefined) delete process.env.GROQ_DEFAULT_MODEL;
    else process.env.GROQ_DEFAULT_MODEL = saved;
  });

  it('keeps a live model and replaces one Groq has taken down', () => {
    delete process.env.GROQ_DEFAULT_MODEL;
    expect(groqModelFor('openai/gpt-oss-20b')).toBe('openai/gpt-oss-20b');
    expect(groqModelFor('llama-3.3-70b-versatile')).toBe('openai/gpt-oss-120b');
    expect(groqModelFor('mixtral-8x7b-32768')).toBe('openai/gpt-oss-120b');
    expect(groqModelFor(undefined)).toBe('openai/gpt-oss-120b');
  });

  it('uses GROQ_DEFAULT_MODEL as the stand-in, unless that one is retired too', () => {
    process.env.GROQ_DEFAULT_MODEL = 'openai/gpt-oss-20b';
    expect(groqModelFor('llama-3.1-8b-instant')).toBe('openai/gpt-oss-20b');
    process.env.GROQ_DEFAULT_MODEL = 'llama-3.3-70b-versatile';
    expect(groqModelFor(undefined)).toBe('openai/gpt-oss-120b');
  });
});
