import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventPump } from '../../src/api/events';
import { TrackHandle, type TrackOwner } from '../../src/api/track';
import { type EventSink, TrackBook } from '../../src/api/track-book';
import { MarrowAsset, MarrowSpine, type Track, type TrackEnd } from '../../src/index';
import { animationIndex, bareEngine, FRAME, fixtureAsset, fixtureFiles, holdTicker, VERSIONS } from './helpers';
import { type ImageLoader, stubFetch, stubImageLoader, useLocalUrls } from './urls';

/*
 * The destruction chain: when a MarrowSpine goes away, every Track of every track, playing or
 * queued, resolves `finished` with `destroyed` once; no skeleton event reaches a listener after
 * that; repeated destroy is a no-op; and destroying one instance never ends the MarrowAsset that
 * other instances share.
 */

/** The reason a promise resolved with, or `pending` when it has not settled by now. */
async function reasonOf(promise: Promise<TrackEnd>): Promise<TrackEnd | 'pending'> {
    return Promise.race([promise, Promise.resolve('pending' as const)]);
}

/** Fails the test when a `finished` promise stays pending past the destruction chain. */
function settledReason(promise: Promise<TrackEnd>): Promise<TrackEnd> {
    return Promise.race([
        promise,
        new Promise<TrackEnd>((_, reject) => {
            setTimeout(() => reject(new Error('Track.finished stayed pending after destroy()')), 2000);
        }),
    ]);
}

useLocalUrls();

describe.each(VERSIONS)('the destruction chain of a Spine %s skeleton', (version) => {
    let asset: MarrowAsset;
    const made: MarrowSpine[] = [];

    function create(options: ConstructorParameters<typeof MarrowSpine>[1] = {}): MarrowSpine {
        const spine = new MarrowSpine(asset, { autoUpdate: false, ...options });

        made.push(spine);

        return spine;
    }

    function steps(spine: MarrowSpine, count: number): void {
        for (let i = 0; i < count; i++) spine.update(FRAME);
    }

    beforeAll(async () => {
        asset = await fixtureAsset(`${version}/spineboy-pro.skel`);
    });

    afterEach(() => {
        for (const spine of made.splice(0)) spine.destroy();
        vi.restoreAllMocks();
    });

    it('resolves every still-open Track of every track with destroyed on a normal destroy', async () => {
        const spine = create();
        // a one-shot that plays to its end before the destroy keeps its `complete` reason
        const alreadyDone = spine.play('shoot', { track: 3 });

        steps(spine, 45);
        expect(await reasonOf(alreadyDone.finished)).toBe('complete');

        const looping = spine.play('walk', { loop: true });
        const onTrackOne = spine.play('aim', { track: 1, loop: true });
        const oneShot = spine.play('jump', { track: 2 });

        steps(spine, 2);
        expect(await reasonOf(oneShot.finished)).toBe('pending');

        spine.destroy();

        expect(spine.destroyed).toBe(true);
        await expect(settledReason(looping.finished)).resolves.toBe('destroyed');
        await expect(settledReason(onTrackOne.finished)).resolves.toBe('destroyed');
        await expect(settledReason(oneShot.finished)).resolves.toBe('destroyed');
        // the reason an earlier end gave is not overwritten
        await expect(alreadyDone.finished).resolves.toBe('complete');

        // repeated destroy is idempotent and changes nothing
        expect(() => {
            spine.destroy();
            spine.destroy();
        }).not.toThrow();
        await Promise.resolve();
        await expect(looping.finished).resolves.toBe('destroyed');
        await expect(oneShot.finished).resolves.toBe('destroyed');
    });

    it('resolves the playing entry and every queued entry, including delayed ones, with destroyed', async () => {
        const spine = create();
        // track 0: a one-second loop with a queue that waits for its first loop, then a long delay
        const current = spine.play('walk', { loop: true });
        const queuedRun = spine.queue('run', { loop: true });
        const queuedJump = spine.queue('jump', { delay: 5 });
        // track 1: a 0.63s one-shot that is still open after two frames, with a queue behind it
        const trackOneCurrent = spine.play('shoot', { track: 1 });
        const trackOneQueued = spine.queue('run', { track: 1, loop: true });
        // track 2: another loop with an explicitly delayed queue
        const trackTwoCurrent = spine.play('walk', { track: 2, loop: true });
        const trackTwoQueued = spine.queue('jump', { track: 2, delay: 10 });

        // a couple of frames: the current entries are live, the queue waits behind them
        steps(spine, 3);
        for (const handle of [queuedRun, queuedJump, trackOneQueued, trackTwoQueued]) {
            expect(await reasonOf(handle.finished)).toBe('pending');
        }
        expect(await reasonOf(trackOneCurrent.finished)).toBe('pending');

        spine.destroy();

        const all = [current, queuedRun, queuedJump, trackOneCurrent, trackOneQueued, trackTwoCurrent, trackTwoQueued];
        for (const handle of all) {
            await expect(settledReason(handle.finished)).resolves.toBe('destroyed');
        }

        // the promises stay settled with the same reason after another destroy and microtasks
        spine.destroy();
        await Promise.resolve();
        for (const handle of all) {
            expect(await reasonOf(handle.finished)).toBe('destroyed');
        }
    });

    it('drops buffered events and dispatches nothing after destroy', async () => {
        const spine = create();
        const starts = vi.fn();
        const events = vi.fn();
        const completes = vi.fn();
        const ends = vi.fn();
        const disposes = vi.fn();

        spine.on('start', starts);
        spine.on('event', events);
        spine.on('complete', completes);
        spine.on('end', ends);
        spine.on('dispose', disposes);

        // a command buffers its `start` until the next update; destroy happens before that flush
        const walk = spine.play('walk', { loop: true });

        spine.queue('run', { loop: true });
        expect(starts).not.toHaveBeenCalled();

        spine.destroy();

        // no flush, no ticker, and manual updates after destroy are no-ops
        steps(spine, 30);
        spine.update(0.25);

        expect(starts).not.toHaveBeenCalled();
        expect(events).not.toHaveBeenCalled();
        expect(completes).not.toHaveBeenCalled();
        // the destroy itself must not emit the track lifecycle events either
        expect(ends).not.toHaveBeenCalled();
        expect(disposes).not.toHaveBeenCalled();
        expect(starts).not.toHaveBeenCalledWith(expect.objectContaining({ animation: 'walk' }), walk);

        // the handle the buffered `start` belonged to still ends with the destroy reason
        await expect(settledReason(walk.finished)).resolves.toBe('destroyed');
    });

    it('stops the pump mid-flush: later events and events a listener caused are dropped', () => {
        const spine = create();
        const seen: string[] = [];
        const starts = vi.fn((track: Track) => seen.push(`start:${track.animation}`));
        const events = vi.fn((...args: unknown[]) => seen.push(`event:${String((args[0] as { name?: string }).name)}`));
        const completes = vi.fn((track: Track) => seen.push(`complete:${track.animation}`));

        spine.on('start', starts);
        spine.on('event', events);
        spine.on('complete', completes);

        // the first `start` of walk destroys the object; the same flush holds the frame events, and
        // the listener's own play/update buffers a second list that the destroy must also drop
        spine.once('start', () => {
            spine.play('run', { loop: true });
            spine.update(FRAME);
            spine.destroy();
        });

        spine.play('walk');
        expect(() => spine.update(FRAME)).not.toThrow();

        // everything after the destroying `start` is silent, and so are later updates
        steps(spine, 60);
        expect(seen).toEqual(['start:walk']);
        expect(starts).toHaveBeenCalledTimes(1);
        expect(events).not.toHaveBeenCalled();
        expect(completes).not.toHaveBeenCalled();
        expect(spine.destroyed).toBe(true);
    });

    it('keeps the reason of a handle that was interrupted before destroy', async () => {
        const spine = create();
        const walk = spine.play('walk', { loop: true });

        steps(spine, 2);
        spine.play('run', { loop: true, mix: 1 });
        steps(spine, 2);
        spine.destroy();

        expect(await settledReason(walk.finished)).toBe('interrupted');
    });
});

describe('a MarrowAsset shared by several MarrowSpine instances', () => {
    const BOY = fixtureFiles('4.2/spineboy-pro.skel');
    const files = new Map<string, string | Uint8Array>([
        ['art/boy.skel', BOY.skeleton],
        ['art/boy.atlas', BOY.atlas],
    ]);
    const options = { skeleton: 'art/boy.skel', atlas: 'art/boy.atlas' } as const;

    let images: ImageLoader;
    const made: MarrowSpine[] = [];
    let asset: MarrowAsset | undefined;

    beforeEach(() => {
        holdTicker();
        images = stubImageLoader();
        stubFetch(files);
    });

    afterEach(() => {
        for (const spine of made.splice(0)) spine.destroy();
        asset?.destroy();
        images.restore();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('destroying one instance leaves the others playing and keeps the asset until the last holder', async () => {
        asset = await MarrowAsset.load(options);
        const first = new MarrowSpine(asset, { autoUpdate: false });
        const second = new MarrowSpine(asset, { autoUpdate: false });

        made.push(first, second);
        const firstWalk = first.play('walk', { loop: true });
        const secondWalk = second.play('walk', { loop: true });
        const secondStarts = vi.fn();

        second.on('start', secondStarts);
        for (let i = 0; i < 4; i++) {
            first.update(FRAME);
            second.update(FRAME);
        }
        expect(secondStarts).toHaveBeenCalledWith(secondWalk);

        // destroy only the first instance
        first.destroy();
        expect(first.destroyed).toBe(true);
        expect(asset.destroyed).toBe(false);
        expect(images.unloads).toEqual([]);

        // the survivor is untouched: it keeps updating and emits while the first instance is gone
        const secondEvents = vi.fn();

        second.on('event', secondEvents);
        for (let i = 0; i < 60; i++) second.update(FRAME);
        expect(secondEvents).toHaveBeenCalled();
        expect(await reasonOf(secondWalk.finished)).toBe('pending');

        // the second instance goes: its tracks resolve destroyed, while the load owner still holds the asset
        second.destroy();
        expect(second.destroyed).toBe(true);
        await expect(settledReason(secondWalk.finished)).resolves.toBe('destroyed');
        expect(asset.destroyed).toBe(false);
        expect(images.unloads).toEqual([]);

        // the last owner lets the shared asset go, which unloads the page image once
        asset.destroy();
        expect(asset.destroyed).toBe(true);
        expect(images.unloads).toEqual(['art/spineboy.png']);
        expect(images.texture('art/spineboy.png')).toBeUndefined();

        // the first handle reported destroyed when its instance went
        await expect(firstWalk.finished).resolves.toBe('destroyed');
    });

    it('unloads the asset when the last MarrowSpine made by MarrowSpine.load is destroyed', async () => {
        const hero = await MarrowSpine.load({ ...options, autoUpdate: false });
        const twin = await MarrowSpine.load({ ...options, autoUpdate: false });

        made.push(hero, twin);
        expect(twin.asset).toBe(hero.asset);
        asset = hero.asset;

        const heroWalk = hero.play('walk', { loop: true });
        const twinWalk = twin.play('run', { loop: true });

        hero.destroy();
        expect(hero.asset.destroyed).toBe(false);
        expect(images.unloads).toEqual([]);
        expect(await heroWalk.finished).toBe('destroyed');

        twin.destroy();
        expect(twin.asset.destroyed).toBe(true);
        expect(images.unloads).toEqual(['art/spineboy.png']);
        await expect(twinWalk.finished).resolves.toBe('destroyed');

        // the afterEach `asset.destroy()` is a harmless extra call on the ended asset
        expect(() => asset?.destroy()).not.toThrow();
    });
});

describe('the book and pump finalization contract', () => {
    let asset: MarrowAsset;

    beforeAll(async () => {
        asset = await fixtureAsset('4.2/spineboy-pro.skel');
    });

    it('TrackBook.closeAll resolves every held handle with destroyed once, even without dispose events', async () => {
        const engine = bareEngine(asset);
        const book = new TrackBook();
        const owner: TrackOwner = { engine, stop: () => undefined };
        const walk = animationIndex(asset.model, 'walk');
        const run = animationIndex(asset.model, 'run');

        // handles the book holds while the engine was never asked to clear and never reported dispose
        const current = new TrackHandle(owner, engine.setAnimation(0, walk, true), 'walk', 1);
        const queued = new TrackHandle(owner, engine.addAnimation(0, run, true, 0), 'run', 0.67);

        book.add(current);
        book.add(queued);
        expect(await reasonOf(current.finished)).toBe('pending');
        expect(await reasonOf(queued.finished)).toBe('pending');

        book.closeAll('destroyed');

        await expect(current.finished).resolves.toBe('destroyed');
        await expect(queued.finished).resolves.toBe('destroyed');

        // a second sweep is a no-op: nothing resolves twice and it does not throw
        expect(() => book.closeAll('destroyed')).not.toThrow();
        await Promise.resolve();
        expect(await reasonOf(current.finished)).toBe('destroyed');
        expect(await reasonOf(queued.finished)).toBe('destroyed');
    });

    it('EventPump.close discards buffered events and every later flush stays silent', () => {
        const pump = new EventPump();
        const engine = bareEngine(asset);
        const book = new TrackBook();
        const owner: TrackOwner = { engine, stop: () => undefined };
        const shoot = animationIndex(asset.model, 'shoot');
        const handle = new TrackHandle(owner, engine.setAnimation(0, shoot, false), 'shoot', 0.63);

        book.add(handle);
        book.absorb(engine.takeEvents(), pump.pending);
        expect(pump.pending.types.length).toBeGreaterThan(0);

        const emit = vi.fn(() => true);
        const sink: EventSink = { destroyed: false, emit, listenerCount: () => 1 };

        pump.close();
        pump.flush(sink, asset.model.events);
        expect(emit).not.toHaveBeenCalled();

        // events pushed after the seal are never dispatched either
        pump.pending.push('start', handle, undefined);
        pump.flush(sink, asset.model.events);
        expect(emit).not.toHaveBeenCalled();
    });
});
