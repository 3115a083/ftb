import test from 'node:test';
import assert from 'node:assert/strict';
import { rankPeople, csvCell } from '../src/rules.js';
import { telegramToHtml } from '../src/page-settings.js';
test('win-rate uses only eligible players and keeps identical rates tied',()=>{
 const rows=rankPeople([{name:'A',played:3,wins:2,metrics:{}},{name:'B',played:6,wins:4,metrics:{}},{name:'C',played:1,wins:1,metrics:{}}],3,[]);
 assert.deepEqual(rows.map(x=>[x.name,x.place]),[['A',1],['B',1],['C',null]]);
});
test('missing penalties never become a better measured zero',()=>{
 const rows=rankPeople([{name:'A',played:3,wins:2,metrics:{received:null}},{name:'B',played:3,wins:2,metrics:{received:2}}],3,['received']);
 assert.equal(rows[0].place,rows[1].place);
});
test('CSV escapes formula prefixes, quotes and newlines',()=>{
 for(const value of ['=SUM(A1)',' +cmd','@foo','\t=1'])assert.match(csvCell(value),/^"'/);
 assert.equal(csvCell('O"Neil\nTwo'),'"O""Neil\nTwo"');
});
test('rules preserve formatting without active HTML or unsafe links',()=>{
 assert.equal(telegramToHtml('<script>',[{offset:0,length:8,type:'bold'}]),'<strong>&lt;script&gt;</strong>');
 assert.equal(telegramToHtml('click',[{offset:0,length:5,type:'text_link',url:'javascript:alert(1)'}]),'click');
 assert.match(telegramToHtml('click',[{offset:0,length:5,type:'text_link',url:'https://example.org/"'}]),/&quot;/);
});

test('Daily awards respect day boundaries and gaps interrupt personal streaks',async()=>{
 const {awards,dayAwards,emptySide}=await import('../src/awards.js');
 const row={day:'2026-01-01',person_id:1,side:'A',winning_side:'A'};
 assert.deepEqual(dayAwards([row,row,{...row,day:'2026-01-02'}]),[]);
 assert.deepEqual(dayAwards(Array(5).fill(row))[0].badges,['streak','regular','perfect']);
 const m={roster:[{id:1,side:'A'},{id:2,side:'B'}],metrics:['hits'],winning_side:'A',values:{1:{hits:3}}};
 const result=awards(m,[1,2,4].map(round_no=>({subject_id:1,amount:1,metric:'hits',round_no})));
 assert.equal(result.shutout,false);
 assert.deepEqual(result.badges.get(1),[]);
 assert.equal(emptySide(m.roster,[1,2].map(subject_id=>({subject_id,metric:'empty_round',total:1}))),null);
});

test('New medal conditions distinguish team hits, personal throws and daily results',async()=>{
 const {awards,dayAwards}=await import('../src/awards.js');
 const m={roster:[{id:1,side:'A'},{id:2,side:'B'}],metrics:['hits'],winning_side:'A',values:{1:{hits:5,empty_round:1},2:{hits:0}}};
 const events=[1,2,3,4,5].map(round_no=>({subject_id:1,amount:1,metric:'hits',round_no}));
 const result=awards(m,events);
 assert.deepEqual(result.badges.get(1),['triple','sniper','solo','fast']);
 assert.equal(result.shutout,true);
 const days=dayAwards(['B','B','B','A','B'].map(winning_side=>({person_id:1,day:'2026-03-01',side:'A',winning_side})));
 assert.deepEqual(days[0].badges,['regular','return']);
});
