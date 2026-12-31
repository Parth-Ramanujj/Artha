import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SendTemplateMessageDto } from './send-template.dto';

describe('SendTemplateMessageDto components', () => {
  // Same transform options as the global ValidationPipe (src/config/app-validation.ts).
  const parse = (obj: unknown) => plainToInstance(SendTemplateMessageDto, obj, { enableImplicitConversion: true });

  const components = [
    { type: 'header', parameters: [{ type: 'image', image: { link: 'https://example.com/a.jpg' } }] },
    { type: 'body', parameters: [{ type: 'text', text: 'Ravi' }] },
  ];

  it('keeps each component object as sent (Meta needs them unchanged)', async () => {
    const dto = parse({ chatId: '919800000000@c.us', templateName: 'x', language: 'en', components });
    expect(dto.components).toEqual(components);
    expect(await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).toHaveLength(0);
  });

  it('rejects components that are not a list of objects', async () => {
    const dto = parse({ chatId: '919800000000@c.us', templateName: 'x', components: ['body'] });
    expect((await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).length).toBeGreaterThan(0);
  });
});
