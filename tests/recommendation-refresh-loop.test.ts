import test from 'node:test';
import assert from 'node:assert/strict';
import {createRecommendationRefreshLoop,AUTO_CHECK_MS} from '../src/server/modules/analytics/recommendation-refresh-loop.ts';
test('composition creates no timer, start is idempotent and stop invalidates callbacks',()=>{
  let ticks=0,scheduled=0,cleared=0;
  const callbacks:(()=>void)[]=[];
  const loop=createRecommendationRefreshLoop(()=>{ticks++;},(tick,delay)=>{
    assert.equal(delay,AUTO_CHECK_MS);scheduled++;callbacks.push(tick);return ()=>{cleared++;};
  });
  assert.equal(loop.running(),false);assert.equal(scheduled,0);
  const stop=loop.start();loop.start();
  assert.equal(scheduled,1);assert.equal(loop.running(),true);
  callbacks[0]();assert.equal(ticks,1);
  stop();stop();assert.equal(cleared,1);assert.equal(loop.running(),false);
  callbacks[0]();assert.equal(ticks,1);
  loop.start();assert.equal(scheduled,2);
  callbacks[0]();callbacks[1]();assert.equal(ticks,2);
  stop();assert.equal(cleared,2);
});
