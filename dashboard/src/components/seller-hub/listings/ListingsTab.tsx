import { useFilters } from '../hub';
import { MappingView } from './MappingView';
import { PlatformListings } from './PlatformListings';
import { Summary } from './Summary';
import './listings.css';

/** The products on each marketplace: what would be refused, the upload file, and the answer to it. */
export default function ListingsTab() {
  const { get } = useFilters();
  const platformId = get('platform');
  if (!platformId) return <Summary />;
  const View = get('view') === 'mapping' ? MappingView : PlatformListings;
  return <View key={platformId} platformId={platformId} />;
}
