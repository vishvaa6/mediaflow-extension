// Threads document_start MAIN-world observer (self-contained when bundled via esbuild).
import {matchesDomain} from '../../core/url.js';
import {
  installSocialMainObserver,
  cleanSocialText,
  extractPolarisVariants,
  extractPolarisThumb
} from '../_engines/social-base.js';

installSocialMainObserver({
  site: 'threads',
  matchHost: h => matchesDomain(h, 'threads.net') || matchesDomain(h, 'threads.com'),
  isApiUrl: url => {
    const h = url.hostname.toLowerCase();
    return (matchesDomain(h, 'threads.net') || matchesDomain(h, 'threads.com') || matchesDomain(h, 'instagram.com')) &&
      /^\/(?:api\/graphql|graphql|ajax\/|api\/v1\/)/i.test(url.pathname);
  },
  captureNode(obj, {upsertRecord}) {
    const code = String(obj.code || obj.shortcode || '');
    if (!code || !/^[A-Za-z0-9_-]{5,64}$/.test(code)) return false;
    const caption = cleanSocialText(
      obj.caption?.text ||
      obj.edge_media_to_caption?.edges?.[0]?.node?.text ||
      obj.text_post_app_info?.text ||
      obj.text ||
      obj.title ||
      '',
      300
    );
    const user = String(obj.user?.username || obj.owner?.username || '').replace(/[^A-Za-z0-9._-]/g, '');
    const buildUrl = idx => {
      const base = user ? `@${user}/post/${code}` : `t/${code}`;
      return `https://www.threads.net/${base}${idx > 1 ? `?img_index=${idx}` : ''}`;
    };
    const carousel = Array.isArray(obj.carousel_media)
      ? obj.carousel_media
      : Array.isArray(obj.edge_sidecar_to_children?.edges)
        ? obj.edge_sidecar_to_children.edges.map(e => e?.node).filter(Boolean)
        : null;

    let changed = false;
    if (carousel && carousel.length) {
      for (let i = 0; i < Math.min(carousel.length, 10); i++) {
        const slide = carousel[i];
        const variants = extractPolarisVariants(slide, 'threads');
        if (!variants.length) continue;
        const idx = i + 1;
        if (upsertRecord(`threads:${code}:${idx}`, {
          id: code,
          code,
          pageUrl: buildUrl(idx),
          index: idx,
          title: caption,
          thumbnail: extractPolarisThumb(slide, 'threads'),
          variants
        })) changed = true;
      }
      return changed;
    }

    const variants = extractPolarisVariants(obj, 'threads');
    if (variants.length) {
      if (upsertRecord(`threads:${code}:1`, {
        id: code,
        code,
        pageUrl: buildUrl(1),
        index: 1,
        title: caption,
        thumbnail: extractPolarisThumb(obj, 'threads'),
        variants
      })) changed = true;
    }
    return changed;
  }
});
