import type { Browser } from 'puppeteer-core';
import { loadPuppeteer } from './puppeteer-loader.cjs';
import { AuthHttpError } from '../auth/http-policy';
import { chromePath } from '../prescriptions/prescription-pdf';

let running = 0;
function unavailable(): never { throw new AuthHttpError(503, 'PDF_UNAVAILABLE', 'PDF unavailable. Check the local browser setup.'); }
export async function renderLocalPdf(html: string | (() => string)): Promise<Buffer> {
  if (running >= 2) throw new AuthHttpError(503, 'PDF_BUSY', 'PDF service is busy. Please try again.');
  running++;
  let browser: Browser | undefined;
  try {
    const puppeteer = await loadPuppeteer();
    browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, pipe: true, timeout: 12000, protocolTimeout: 15000, args: ['--disable-background-networking','--disable-sync','--disable-component-update','--no-first-run','--no-default-browser-check'] });
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', request => { void (request.url() === 'about:blank' ? request.continue() : request.abort()).catch(() => undefined); });
    await page.setContent(typeof html === 'string' ? html : html(), { waitUntil: 'load', timeout: 10000 });
    const bytes = Buffer.from(await page.pdf({ preferCSSPageSize: true, printBackground: true, timeout: 10000 }));
    if (bytes.length < 100 || bytes.length > 8 * 1024 * 1024 || bytes.subarray(0,5).toString('ascii') !== '%PDF-') unavailable();
    return bytes;
  } catch { return unavailable(); }
  finally {
    try { if (browser) await browser.close(); } catch { browser?.process()?.kill(); } finally { running--; }
  }
}
