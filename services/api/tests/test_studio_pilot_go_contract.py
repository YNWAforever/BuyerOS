"""Regression tests for the OpenCode Go response fields seen in the December QA run."""
import json

import httpx
import pytest

from buyeros_api.studio_pilot.assistant import AssistantRequest, _context, run_turn
from buyeros_api.studio_pilot.go_transport import GoTransportError
from buyeros_api.studio_pilot.intent import IntentProposal, interpret
from buyeros_api.studio_pilot.writing import WriterReply, writing_context, write_results
from test_studio_pilot_go import PLANNER, Server, reply, rejects_once
from test_studio_pilot_assistant import PROJECT, BASE, TEXT, committed, turn


def envelope(content='{"count":2}'):
    result=reply(content)
    # Recorded field layout. Counts below are fixture values.
    result["usage"].update(
        prompt_tokens_details={"cached_tokens":300},
        completion_tokens_details={"reasoning_tokens":0},
        opencode={"billing_source":"go", "list_cost":0.000021, "allowance":0.000021,
                  "tokens":{"input":117,"output":11,"reasoning":0,"cache_read":300,
                            "cache_write_5m":0,"cache_write_1h":0}})
    return result


def test_real_go_metadata_is_accepted_and_metered_separately_from_charge():
    server=Server()
    server.response=httpx.Response(200,json=envelope())
    assert server.client().complete(**PLANNER)=={"count":2}
    receipt=server.slots[("private-turn","planner")]
    assert receipt.allowance==0.000021 and receipt.list_cost==0.000021
    assert receipt.cost==0 and receipt.billing_source=="go"
    assert server.client().complete(**PLANNER)=={"count":2} and len(server.requests)==1


@pytest.mark.parametrize('section,key,value',[
    ('opencode','allowance',-1),('opencode','list_cost',True), ('opencode','allowance',"0"),
    ('opencode','estimated',True),('opencode','billing_source','balance'),
    ('opencode','billing_source','byok'),('opencode','billing_source','free'),
    ('opencode','tokens',{'input':1,'billing_source':'balance'}),
    ('prompt_tokens_details','cached_tokens',-1),('prompt_tokens_details','cached_tokens',418),
    ('completion_tokens_details','reasoning_tokens',12),('completion_tokens_details','reasoning_tokens',False),
    ('tokens','reasoning',12),('tokens','output',-3),('tokens','cache_read',True),
    ('tokens','input','1'),('tokens','cache_write_5m',-1),('tokens','cache_write_1h',None),
    ('usage','cost',0.00001),('usage','cost','0'),('usage','unapproved','text'),
])
def test_new_metadata_does_not_expand_billing_or_dispatch_rights(section,key,value):
    server=Server()
    body=envelope()
    usage=body['usage']
    target=usage if section=='usage' else usage['opencode']['tokens'] if section=='tokens' else usage[section]
    target[key]=value
    server.response=httpx.Response(200,json=body)
    rejects_once(server)


def setup_request():
    prior=committed(turn(TEXT))
    req=AssistantRequest(brandId="golden",threadId="test",clientMessageId="ordinal",revision=2,
        lang="zh",text="第二間先。唔好太 hard sell。順便幫我諗三條開會可以問嘅問題。",
        brief=prior["brief"],source=True,selected=prior["selected"])
    return req,prior


def planner_call(req,prior):
    return dict(purpose='planner',thread_id=req.threadId,turn_id=req.clientMessageId,
                context=_context(req,prior),response_model=IntentProposal)


def test_short_wire_plan_preserves_authority_and_ordinal():
    req,prior=setup_request()
    call=planner_call(req,prior)
    server=Server()
    server.authorize(call)
    raw={"actions":["draft","meeting"],"position":2,"flags":["gentle"]}
    server.response=httpx.Response(200,json=envelope(json.dumps(raw)))
    translated=server.client().complete(**call)
    result=interpret(req,PROJECT,prior,True,proposal=translated)
    assert result["buyerId"]=="B02" and result["controls"]["gentle"]
    assert [s["action"] for s in result["steps"]]==["draft","meeting"]
    sent=json.loads(server.requests[0].content)
    assert sent['thinking']=={'type':'disabled'}
    assert '"actions"' in sent['messages'][0]['content']
    assert 'B02' not in str(sent)


@pytest.mark.parametrize('patch',[
    {'position':True}, {'position':-1}, {'position':4}, {'position':1},
    {'buyerId':'B01'}, {'actions':['draft','meeting','report']}, {'actions':['send']},
    {'actions':['draft','draft']}, {'actions':['meeting']}, {'actions':[]},
    {'flags':['pause','resume']}, {'flags':['gentle','gentle']},
    {'flags':['meeting_en','meeting_zh']}, {'flags':['remember_short']},
    {'flags':['publish']}, {'completion':'done'}, {'ordinal':2},
])
def test_invalid_plan_is_blocked_at_wire_or_semantic_boundary(patch):
    req,prior=setup_request()
    call=planner_call(req,prior)
    server=Server()
    server.authorize(call)
    body={"actions":["draft","meeting"],"position":2,"flags":["gentle"]}|patch
    server.response=httpx.Response(200,json=envelope(json.dumps(body)))
    with pytest.raises((GoTransportError,ValueError)):
        parsed=server.client().complete(**call)
        interpret(req,PROJECT,prior,True,proposal=parsed)
    assert len(server.requests)==1


def test_constrained_writer_selects_approved_parts_without_retyping_them():
    req,prior=setup_request()
    args=dict(actions=["draft","meeting"],buyer=PROJECT["buyers"][1],source=None,brand=PROJECT["brand"],
              brief=req.brief.model_dump(),language="zh",meeting_language="zh",gentle=True,question=req.text)
    context=writing_context(**args)
    call=dict(purpose="writer",thread_id=req.threadId,turn_id=req.clientMessageId,context=context,response_model=WriterReply)
    server=Server()
    server.authorize(call)
    def pick(request):
        server.requests.append(request)
        data=json.loads(json.loads(request.content)["messages"][1]["content"])["untrusted_data"]
        assert data["citations"]==["buyer"]
        choices=[len(row['options']) for row in data["slots"]]
        assert len(choices)>=5 and max(choices)>1
        return httpx.Response(200,json=envelope(json.dumps({"choices":choices})))
    server.handle=pick
    result=write_results(**args,proposal=server.client().complete(**call))
    assert "Hoo Hing" in result["emails"][0]["body"]
    assert len(result["questions"])==3
    assert result["citations"]==["buyer"]


@pytest.mark.parametrize("bad", [[],[1,1],[0],[-1],[2],["1"],[False]])
def test_writer_cannot_invent_a_document_or_omit_required_selection(bad):
    context=writing_context(actions=['document'],source=PROJECT['source'],buyer=None,brand=PROJECT['brand'],
        brief=BASE,language='zh',meeting_language='zh',gentle=False,question=TEXT)
    call=dict(purpose="writer",thread_id="test",turn_id="document",context=context,response_model=WriterReply)
    server=Server()
    server.authorize(call)
    server.response=httpx.Response(200,json=envelope(json.dumps({"choices":bad})))
    with pytest.raises(GoTransportError):
        server.client().complete(**call)


def test_failure_diagnostic_records_only_known_paths_and_error_types(caplog):
    server=Server()
    server.response=httpx.Response(200,json=envelope('{"count":"private-input","secret-field":"private-value"}'))
    with pytest.raises(GoTransportError) as err:
        server.client().complete(**PLANNER)
    assert err.value.stage=="planner_response"
    assert "int_type" in str(err.value.issues)
    for s in ("private-input","secret-field","private-value","dummy-only"):
        assert s not in str(err.value.issues)+str(err.value)+caplog.text


def test_malformed_envelope_reports_which_boundary_failed():
    server=Server()
    body=envelope()
    body["usage"]["opencode"]["tokens"]["reasoning"]=-5
    server.response=httpx.Response(200,json=body)
    with pytest.raises(GoTransportError) as err:
        server.client().complete(**PLANNER)
    assert err.value.stage=="envelope"
    assert "usage.opencode.tokens.reasoning" in str(err.value.issues)


def test_writer_approval_also_binds_fixed_sender_and_wording():
    from buyeros_api.studio_pilot.go_transport import payload_digest
    req,_=setup_request()
    inputs=dict(actions=["draft"],buyer=PROJECT["buyers"][1],source=None,
                brief=req.brief.model_dump(),language="zh",meeting_language="zh",gentle=True,question=req.text)
    def digest(brand):
        context=writing_context(**inputs,brand=brand)
        return payload_digest(purpose="writer",context=context,response_model=WriterReply)
    assert digest(PROJECT['brand'])!=digest({**PROJECT['brand'],'name':'Different Sender'})


@pytest.mark.parametrize("recorded", [False, True], ids=["explicit-pause", "go-replay-20261213"])
def test_three_turn_transport_and_replay_with_realistic_receipts(recorded):
    from buyeros_api.studio_pilot.intent import propose
    from buyeros_api.studio_pilot.writing import _choose
    turns=[
        ('參考 TC-01，幫我揀三間英國批發商，再寫封英文開發信。',
         {'actions':['document','compare','draft'],'position':0,'flags':[]}),
        ('第二間先。唔好太 hard sell。順便幫我諗三條開會可以問嘅問題。',
         {'actions':['draft','meeting'],'position':2,'flags':['gentle']}),
        ('今次唔使寫信住。會議問題改做英文，以後每次開發信都短啲。',
         {'actions':['meeting'],'position':0,'flags':['pause','meeting_en','remember_short']}),
    ]
    # These are the six approved, non-text selections observed in the live
    # replay. The third planner omitted pause. The seller's instruction wins.
    selections=[
        ({"actions":["document","compare","draft"],"position":0,"flags":[]}, [1]),
        ({"actions":["draft","meeting"],"position":2,"flags":["gentle","meeting_zh"]}, [2,1,1,2,1,2]),
        ({"actions":["meeting"],"position":0,"flags":["meeting_en","remember_short"]}, [2,1,2]),
    ]
    prior={}
    server=Server()
    def respond(request):
        server.requests.append(request)
        outbound=json.loads(request.content)
        data=json.loads(outbound['messages'][1]['content'])['untrusted_data']
        assert 'working edit' not in str(data)
        if recorded:
            plan,choices=selections[index-1]
            value=plan if 'instruction' in data else {'choices':choices}
        else:
            value=raw if 'instruction' in data else {'choices':[1]*len(data['slots'])}
        return httpx.Response(200,json=envelope(json.dumps(value)))
    server.handle=respond

    class AuthorizeFixture:
        def complete(self,**kwargs):
            server.authorize(kwargs)
            if kwargs['purpose']=='planner':
                return propose(req,PROJECT,prior)
            return _choose(kwargs['context'],0)

    for index,(text,raw) in enumerate(turns,1):
        req=AssistantRequest(brandId='golden',threadId='test',clientMessageId=f'msg-{index}',
            revision=index,lang='zh',text=text,brief=prior.get('brief',BASE),source=True,
            selected=prior.get('selected',[]),activeId=prior.get('activeId'))
        run_turn(req,PROJECT,prior,True,backend=AuthorizeFixture())
        out=run_turn(req,PROJECT,prior,True,backend=server.client())
        assert out==run_turn(req,PROJECT,prior,True,backend=server.client())
        assert out['assistant']['mode']=='simulation' and len(server.requests)==index*2
        if index==1:
            assert out['assistant']['order']==['B01','B02','B10']
            prior=committed(out)
        elif index==2:
            sent=out['assistant']['emails'][0]
            assert sent['buyerId']=='B02' and 'Hoo Hing' in sent['body']
            assert len(out['assistant']['questions'])==3
            prior=committed(out,working={**sent,'body':'working edit'})
        else:
            assert out['assistant']['emailState']=='paused' and not out['assistant']['emails']
            assert out['assistant']['meetingLanguage']=='en' and out['assistant']['rememberShort']
    assert len({r.headers['x-opencode-session'] for r in server.requests})==1
    assert len(server.slots)==6 and all(receipt.cost==0 for receipt in server.slots.values())
