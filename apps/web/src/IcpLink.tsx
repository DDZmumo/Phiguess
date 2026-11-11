import './icp-link.css';

const filing=import.meta.env.VITE_ICP_NUMBER?.trim();
export function IcpLink({className='',backdrop=false}:{className?:string;backdrop?:boolean}) {
  if(!filing)return null;
  return <>{backdrop&&<div className="title-icp-blur" aria-hidden="true"/>}<a className={`icp-link ${className}`} href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">{filing}</a></>;
}
