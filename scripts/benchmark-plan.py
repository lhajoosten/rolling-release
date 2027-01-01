"""Reproduce SHA-256 history against an installed release-log CLI. Only writes a disposable repository."""
import os, time, resource, shutil, shlex
import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile

cli = Path(sys.argv[1]).resolve(strict=True)
repository = "acme/widget"
count=int(sys.argv[2])
fmt=sys.argv[3]
assert fmt in ("sha1","sha256") and 1<=count<=1000
with tempfile.TemporaryDirectory(prefix="rr-replay-") as directory:
    root = Path(directory)
    def git(*args, data=None):
        return subprocess.run(["git", *args], cwd=root, text=True, input=data, capture_output=True, check=True).stdout.strip()
    git("init", "-b", "main", "--object-format="+fmt)
    git("remote", "add", "origin", "https://source.tanstack.com/@acme/widget")
    stream = []
    def commit(mark, ref, parent, subject, content):
        stream.extend(["commit refs/heads/"+ref, f"mark :{mark}", "committer Fixture <fixture@example.invalid> 1760000000 +0000",f"data {len(subject)}",subject])
        if parent:
            stream.append(f"from :{parent}")
        stream.extend(["M 100644 inline example.txt", f"data {len(content)}",content,""])
    commit(1, "main", None, "chore(repo): baseline", "start")
    last = 1
    pulls = []
    for number in range(1,count+1):
        originals = []
        parent = last
        for index in range(2 if number == 1 else 1):
            mark = 3*number+index
            subject = f"feat(widget): add capability {number}.{index}"
            content = f"update {number}.{index}"
            commit(mark,"review",parent,subject,content)
            originals.append((mark,parent,subject))
            parent = mark
        land = 3*number+2
        commit(land,"main",last,f"custom squash {number}",content)
        pulls.append((number,last,originals,land))
        last = land
    stream.extend(["reset refs/heads/review","","done",""])
    git("fast-import","--quiet","--export-marks=.git/marks",data="\n".join(stream))
    marks={int(k[1:]):v for k,v in (line.split() for line in (root/".git/marks").read_text().splitlines())}
    git("tag","v1.2.3",marks[1])
    git("restore","--staged","--worktree","--source=HEAD",".")
    trees=dict(line.split() for line in git("log","--stdin","--format=%H %T",data="\n".join(marks.values())+"\n").splitlines())
    assert len(set(trees.values()))==count+2
    assert git("branch","--format=%(refname:short)")=="main"
    evidence=dict(schema=1,repository=repository,provider="source",releaseBranch="main",producer=marks[last],source=marks[last],date="2026-12-30",publishedReleases=[],pullRequests=[])
    for number,parent,commits,land in pulls:
        originals=[dict(sha=marks[key],subject=title,author="alice",gitAuthor=dict(name="Fixture",email="fixture@example.invalid"),parents=[marks[prev]],tree=trees[marks[key]],corroboration=dict(kind="local-git")) for key,prev,title in commits]
        head=originals[-1]
        evidence["pullRequests"].append(dict(number=number,state="merged",commitCount=len(commits),base=dict(repository=repository,ref="main",sha=marks[parent]),head=dict(repository=repository,ref=f"feature-{number}",sha=head["sha"],tree=head["tree"]),landingKind="squash",landings=[marks[land]],originalCommits=originals,requiredAction=None))
    before=git("show-ref")
    wrapper=root/".git"/"git"
    calls=root/".git"/"calls"
    wrapper.write_text("#!/bin/sh\necho git >> "+shlex.quote(str(calls))+"\nexec "+shlex.quote(shutil.which("git"))+' "$@"\n')
    wrapper.chmod(0o755)
    env=dict(os.environ,PATH=str(wrapper.parent)+":"+os.environ['PATH'])
    def run(sample,expect):
        calls.write_text("")
        start=time.monotonic()

        (root/".git/evidence.json").write_text(json.dumps(sample))
        result=subprocess.run(["node",str(cli),"plan","--repository",repository,"--json","--evidence",".git/evidence.json"],cwd=root,capture_output=True,text=True,timeout=300,env=env)
        parsed=json.loads(result.stdout)
        print(json.dumps(dict(landings=count,format=fmt,seconds=round(time.monotonic()-start,3),git=len(calls.read_text().splitlines()),api=0,retryMs=0,inputBytes=len(json.dumps(sample)),outputBytes=len(result.stdout.encode()),peakChildKiB=resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)),flush=True)
        print(parsed["status"],parsed["version"],len(parsed["changes"]),parsed["digest"],[item["code"] for item in parsed["blockers"]],flush=True)
        assert parsed["status"]==expect and result.returncode == (0 if expect=="planned" else 1)
        if expect=="planned":
            assert parsed["version"]=="1.3.0" and len(parsed["changes"])==count+1
        return result.stdout
    output=run(evidence,"planned")
    assert run({**evidence,"pullRequests":list(reversed(evidence["pullRequests"]))},"planned")==output
    for mode in (["wrong-tree","missing-original"] if count==101 else []):
        changed=copy.deepcopy(evidence)
        first=changed["pullRequests"][0]
        if mode=="wrong-tree":
            first["originalCommits"][0]["tree"]=trees[marks[1]]
        else:
            first["originalCommits"].pop(0)
            first["commitCount"]=1
        run(changed,"blocked")
    assert before==git("show-ref") and git("status","--porcelain")==""
    print("PASS distinct trees, reordered replay and unchanged refs and worktree")
