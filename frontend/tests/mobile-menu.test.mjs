import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMobileMenu } from '../src/shared/mobile-menu.js';

test('mobile menu preserves scroll, locks page and restores focus on close', () => {
    const oldDocument=globalThis.document, oldWindow=globalThis.window;
    const attrs=new Map(), properties=new Map(), classes=new Set();
    let focusOptions, scrollOptions;
    const burger={setAttribute:(k,v)=>attrs.set(k,v),focus:options=>focusOptions=options};
    const panel={hidden:true}, scrim={hidden:true}, main={inert:false}, footer={inert:false};
    const nodes={'.burger':burger,'#mobile-menu':panel,'.mobile-menu-scrim':scrim};
    const root={querySelector:key=>nodes[key],querySelectorAll:()=>[main,footer]};
    globalThis.document={body:{style:{setProperty:(k,v)=>properties.set(k,v),removeProperty:k=>properties.delete(k)}},documentElement:{classList:{add:k=>classes.add(k),remove:k=>classes.delete(k)}}};
    globalThis.window={scrollY:1234,scrollTo:options=>scrollOptions=options};
    try {
        const saved=applyMobileMenu(root,true);
        assert.equal(saved,1234);
        assert.equal(properties.get('--menu-scroll'),'-1234px');
        assert.ok(classes.has('mobile-menu-open'));
        assert.equal(panel.hidden,false);
        assert.equal(scrim.hidden,false);
        assert.equal(main.inert,true);
        assert.equal(attrs.get('aria-expanded'),'true');
        assert.equal(scrollOptions,undefined);
        globalThis.window.scrollY=0;
        applyMobileMenu(root,false,saved);
        assert.equal(panel.hidden,true);
        assert.equal(scrim.hidden,true);
        assert.equal(main.inert,false);
        assert.equal(footer.inert,false);
        assert.equal(classes.size,0);
        assert.equal(properties.size,0);
        assert.equal(attrs.get('aria-expanded'),'false');
        assert.deepEqual(scrollOptions,{top:1234,left:0,behavior:'instant'});
        assert.deepEqual(focusOptions,{preventScroll:true});
    } finally {globalThis.document=oldDocument;globalThis.window=oldWindow;}
});
