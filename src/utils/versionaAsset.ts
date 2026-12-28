import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const ASSET_LOCALI = /(?<=(?:src|href)=")\/(?:js|css)\/[\w.-]+(?=")/g;

/**
 * Legge una pagina HTML e aggiunge `?v=<hash>` ai nostri JS e CSS.
 * Cloudflare li fa tenere in cache al browser per ore: senza, dopo un deploy
 * l'HTML nuovo gira con il JS vecchio.
 */
export async function leggiHtmlVersionato(file: string): Promise<string> {
    const html = await readFile(path.join(process.cwd(), file), 'utf8');
    const urls = [...new Set(html.match(ASSET_LOCALI))];
    const versioni = new Map(
        await Promise.all(
            urls.map(async (url) => {
                const contenuto = await readFile(
                    path.join(process.cwd(), 'public', url)
                );
                const hash = createHash('sha256')
                    .update(contenuto)
                    .digest('hex')
                    .slice(0, 10);
                return [url, `${url}?v=${hash}`] as const;
            })
        )
    );
    return html.replace(ASSET_LOCALI, (url) => versioni.get(url) ?? url);
}
