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
