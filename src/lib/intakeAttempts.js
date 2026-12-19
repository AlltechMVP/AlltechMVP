// Never use the candidate mirror as an attempt log. Only the server can acknowledge receipt.
export function attemptPayload(form,job,requestId){
  const {name,email,phone='',answer=''}=form;
  if(!job||!requestId||!name?.trim()||!email?.trim()||name.length>120||email.length>254||
      phone.length>40||answer.length>500) throw Error('Check the order and contact fields.');
  return {job,request_id:requestId,answers:{name,email,phone,answer}};
}
export async function submitAttempt(db,payload){
  const {data,error}=await db.rpc('receive_application',payload);
  if(error || !data?.id || data.request_id!==payload.request_id || data.job!==payload.job)
    throw Error('Receipt unconfirmed. Check that the job is open and retry without changing your answers.');
  return data;
}

const emailKey=value=>String(value||'').trim().toLowerCase();
const phoneKey=value=>String(value||'').replace(/\D/g,'').replace(/^1(?=\d{10}$)/,'');
export function signals(answers,person){
  const phone=phoneKey(answers.phone);
  if(emailKey(answers.email)===emailKey(person.email))return 'Email';
  if(phone.length>=10&&phone===phoneKey(person.phone))return 'Phone only';
  return '';
}
export function proposal(entry,choice,note){
  if(!choice||!note?.trim()||note.trim().length>240)throw Error('Choose a profile decision and enter a reason.');
  const create=choice==='new';
  if(create&&entry.matches.some(m=>m.signal==='Email'))throw Error('This email is already in use. Verify the existing profile first.');
  if(!create&&!entry.matches.some(m=>m.id===choice))throw Error('Refresh the available profiles.');
  return {attempt:entry.id,revision:entry.events.length,operation:create?'Create':'Link',
    person:create?null:choice,reason:note.trim()};
}
export async function recordDecision(db,payload){
  const {data,error}=await db.rpc('decide_intake',payload);
  if(error||data?.id!==payload.attempt||data?.revision!==payload.revision+1||data?.operation!==payload.operation)
    throw Error('Decision unconfirmed. Reload and review the latest history.');
  return data;
}
