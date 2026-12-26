import { readFileSync } from 'node:fs'
const corpus = JSON.parse(readFileSync(new URL('fixtures/search-corpus.json', import.meta.url), 'utf8'))
const { pairs, other, vectors } = corpus
const notes = pairs.map(([title, body]) => title + '\n' + body)
const questions = [...pairs.map((x) => x[2]), ...other]
const prompt = 'Instruct: Given a project question, retrieve the most relevant supporting note.\nQuery: '
const inputs = notes.concat(questions.map((s) => prompt + s))
// Real synthetic fixture, offline provider. No traffic or credentials.
// Only the retained vector prefix is needed for a ranking reproduction.
const model = `import {WorkerEntrypoint} from 'cloudflare:workers'
const inputs=${JSON.stringify(inputs)}
const vectors=${JSON.stringify(vectors)}
export class Inference extends WorkerEntrypoint{
 async run(name,{text}){
   if(name!==${JSON.stringify(corpus.model)}||text.length>16)throw Error('Unexpected call')
   return {data:text.map(t=>{
     const i=inputs.indexOf(t)
     if(i<0)return null
     const v=Array(1024).fill(0)
     const r=atob(vectors[i])
     for(let j=0;j<r.length;j++){const b=r.charCodeAt(j);v[j]=b>127?b-256:b}
     return v
   })}
 }
}
export default {fetch(){return new Response(null,{status:404})}}`
export { model, pairs, questions, other }
