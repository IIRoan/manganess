import { stripHtmlToText } from '../stripHtmlToText';

const RAW =
  '<p>Foo.</p><p><b>Original Webtoon:</b> <a href="https://example.com/a?b=1&amp;c=2">Naver</a><br/>End</p>';
const TEXT = 'Foo.\n\nOriginal Webtoon: Naver\nEnd';

const encode = (html: string) =>
  html.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

describe('stripHtmlToText', () => {
  it('drops whole tags, not just their angle brackets', () => {
    expect(stripHtmlToText(RAW)).toBe(TEXT);
  });

  it('drops tags that only appear after decoding entities', () => {
    expect(stripHtmlToText(encode(RAW))).toBe(TEXT);
    expect(stripHtmlToText('&#60;b&#62;Bold&#x3c;/b&#x3e;')).toBe('Bold');
  });

  it.each(['a < b and c > d', 'I <3 this', '1 < 2', 'Tom & Jerry'])(
    'keeps "%s", raw or encoded',
    (text) => {
      expect(stripHtmlToText(text)).toBe(text);
      expect(stripHtmlToText(encode(text))).toBe(text);
    }
  );

  it.each([
    '<<b>script>alert(1)<</b>/script>',
    '<scr<b>ipt>alert(1)</scr</b>ipt>',
    '&lt;script&gt;alert(1)&lt;/script&gt;',
    '<&lt;b>script&gt;alert(1)',
    '<img src=x onerror=alert(1)',
    '<<<script',
    '<!<b>-- x -->',
  ])('leaves no tag behind for %s', (html) => {
    // HTML only opens a tag when "<" is directly followed by one of these.
    expect(stripHtmlToText(html)).not.toMatch(/<[a-z/!?]/i);
  });
});
