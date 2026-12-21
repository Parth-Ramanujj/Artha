import { renderWebhookInspectorHtml } from './webhook-inspector.html';

/**
 * The request list is built with innerHTML from what any sender posted to the public echo route,
 * so every value it interpolates must pass through escapeHtml (SEC-01).
 */
describe('webhook inspector request list escaping', () => {
  const html = renderWebhookInspectorHtml('http://localhost:2785/api/webhook-test/echo');
  const start = html.indexOf('container.innerHTML = filtered.map(');
  const template = html.slice(start, html.indexOf(".join('')", start));

  it('finds the request list template', () => {
    expect(start).toBeGreaterThan(-1);
    expect(template).toContain('request-path');
  });

  it('escapes every interpolated value except the two the page computes itself', () => {
    const markup = template.slice(template.indexOf('return `'));
    const values = [...markup.matchAll(/\$\{([^`]*?)\}(?=[^}]*?(?:<|"|`|\s))/g)].map(m => m[1].trim());
    const unescaped = values.filter(
      v =>
        !v.startsWith('escapeHtml(') &&
        v !== "isActive ? 'active' : ''" &&
        v !== 'methodClass' &&
        !v.startsWith('preview ?'),
    );
    expect(unescaped).toEqual([]);
    expect(markup).toContain('escapeHtml(preview)');
    expect(template).toContain(".replace(/[^a-z]/g, '')"); // methodClass keeps letters only
  });
});
