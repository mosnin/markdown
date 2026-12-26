#!/usr/bin/env python3
"""Prepare licensed assets from an exported Poggle UI review. No network access."""
from pathlib import Path
import argparse, base64, hashlib, json, subprocess, tomllib
parser=argparse.ArgumentParser()
parser.add_argument('review',type=Path)
parser.add_argument('catalog',type=Path)
parser.add_argument('inter_license',type=Path)
args=parser.parse_args()
target=Path(__file__).resolve().parents[1]/'.private'
target.mkdir(exist_ok=True)
files=json.JSONDecoder().raw_decode(args.review.read_text().split('window.POGGLE_FILES=',1)[1])[0]
def decode(path):
 return base64.b64decode(files[path].split(',',1)[1],validate=True)
for name in ['icon.png','admetos.png','inter.woff2']:
 (target/name).write_bytes(decode(name))
(target/'inter-license.txt').write_bytes(args.inter_license.read_bytes())
sounds=target/'sounds'
sounds.mkdir(exist_ok=True)
index={cue['filename']:cue for cue in tomllib.loads(args.catalog.read_text())['cue']}
accepted={}
for k in sorted(files):
 if not k.startswith('sounds/') or not k.endswith('.wav'):continue
 raw=decode(k)
 name=k.split('/')[-1]
 if hashlib.sha256(raw).hexdigest()!=index[name]['sha256']:raise SystemExit('Digest mismatch for '+name)
 accepted[index[name]['event']]=name.replace('.wav','.mp3')
 subprocess.run(['ffmpeg','-v','error','-y','-i','pipe:0','-map_metadata','-1','-ac','2','-ar','48000','-c:a','libmp3lame','-q:a','3',str(sounds/accepted[index[name]['event']])],input=raw,check=True)
if len(accepted)!=16:raise SystemExit('Expected 16 assigned cues')
(target/'assignments.json').write_text(json.dumps(accepted,sort_keys=True))
print('Verified',len(accepted),'Product Pro WAV digests. Encoded',sum(f.stat().st_size for f in sounds.glob('*.mp3')),'bytes.')
