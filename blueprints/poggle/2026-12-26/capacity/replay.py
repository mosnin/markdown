"""Offline capacity and evidence sensitivity, using local Pro checkouts.

python3 replay.py /path/to/systems-pro /path/to/structures-pro /path/to/new-results
"""
import json, sys, subprocess, pathlib
system,structure,out=map(lambda x:pathlib.Path(x).resolve(),sys.argv[1:])
out.mkdir()
def run(cwd,*args,allow=(0,)):
    p=subprocess.run(list(map(str,args)),cwd=cwd,capture_output=True,text=True)
    if p.returncode not in allow:raise SystemExit(p.stderr or p.stdout)
    return p.stdout
def save(name,body):
    filename=out/(name+'.json')
    filename.write_text(json.dumps(body,indent=2)+'\n')
    return filename
def pro(label,action,data):
    report=json.loads(run(structure,sys.executable,'-m','structures',action,save(label,data)))
    save(label+'-report',report)
    return report
def task(name,role,length,after=()):
    return dict(id=name,release=0,deadline=5,after=after,modes=[
        dict(id='standard',duration=length,needs={role:1})])
def pool(limit):return dict(capacity=[limit]*5,limit=limit)
for n in (1,2):
    pro('review-'+str(n),'allocate',{
        'schema':'structures.calendar.v1','case':'review','revision':n,
        'title':'Independent release checks',
        'promise':'Approve two deliverables after independent reproduction by minute 15.',
        'scope':dict(live=False,minutes=3,assumptions='Workers and reproducers have independent identities. Reviewers can perform one inspection at a time.'),
        'pools':dict(agents=pool(2),witnesses=pool(2),reviewers=pool(n)),
        'aliases':dict(lead='reviewers',approver='reviewers'),
        'tasks':[task('first','agents',2),task('second','agents',2),
             task('redo_first','witnesses',1,['first']),task('redo_second','witnesses',1,['second']),
             task('check_first','lead',2,['redo_first']),task('check_second','approver',2,['redo_second'])]})
pro('receiver','analyze',{
    'schema':'structures.case.v1','case':'notification','actor':'Poggle destination adapter',
    'promise':'Issue exactly one external action by the deadline.',
    'revision':1,'scope':dict(live=False,steps=1,commit=10),'actions':['send','stop'],
    'worlds':[dict(id='missing',visible=['timeout'],valid=['send']),dict(id='done',visible=['timeout'],valid=['stop'])],
    'changes':[dict(id='key',adds_action=dict(name='reuse_key',valid_in=['missing','done'])),
       dict(id='lookup',at=9,adds_observation=dict(missing='absent',done='received')),
       dict(id='delayed',at=11,adds_observation=dict(missing='absent',done='received'))]})
cli=out/'capacity.cjs'
run(system,sys.executable,'build.py','base/systems040.html',cli,'--cli')
spec=json.loads(run(out,'node',cli,0))['spec']
studies=[]
# Use fixed, matched schedules. Cost units are deliberately synthetic.
for objective in ('cost','waiting'):
    for floor in (0,14,15):
        case=json.loads(json.dumps(spec))
        name=objective+'-'+str(floor)
        case['grid']['direct']=[10,11,12,13,14,15,16]
        case['options']['minDirect']=floor
        case['model']['name']='Poggle dispatch envelope'
        case['options']['objective']=objective
        r=json.loads(run(out,'node',cli,save(name,case),allow=(0,1)))
        proof=json.loads(run(out,'node',cli,'--verify',save(name+'-report',r)))
        assert proof['verified'] and not proof['externalActionAuthorized']
        studies.append(dict(floor=floor,objective=objective,solution=r['solution'],winner=r['winner'],
            validation=r['validation'],boundary=r['boundary'],sha256=proof['reportSha256']))
print(save('results',studies))
